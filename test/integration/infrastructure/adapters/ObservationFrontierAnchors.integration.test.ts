import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WARP_SUPPORT_LIMITS } from '../../../../src/application/WarpWriteComposition.ts';
import ObservationCustodyRoots from '../../../../src/domain/services/custody/ObservationCustodyRoots.ts';
import ObservationSupportFault from '../../../../src/domain/services/custody/ObservationSupportFault.ts';
import ObservationSupportRefused from '../../../../src/domain/services/custody/ObservationSupportRefused.ts';
import ObservationSupportRetained from '../../../../src/domain/services/custody/ObservationSupportRetained.ts';
import { buildObservationConstructionRef } from '../../../../src/domain/utils/ObservationRefLayout.ts';
import ObservationCarrierMessage from '../../../../src/infrastructure/adapters/ObservationCarrierMessage.ts';
import FixtureHeads from '../../../helpers/FixtureHeads.ts';
import { attempt, commitCount, commitsAddedByOneChangedHead, request, retained } from '../../../helpers/FrontierAnchorRetention.ts';
import { createRng } from '../../../helpers/seededRng.ts';
import ObservationCustodyFixture, {
  FIXTURE_GRAPH,
  basisTree,
  git,
  narrowed,
  writerCommits,
} from '../../../helpers/ObservationCustodyFixture.ts';

/**
 * Frontier anchors as custody's support contract states them (#1197): a write's basis is
 * retained through shared, deterministic anchor commits, so the new commits a write adds
 * when one writer head changes do not grow with the writer count, two clones hold the same
 * anchors for the same frontier, and verification still holds every head the basis names.
 */
const fixture = new ObservationCustodyFixture();
const fixtureHeads = new FixtureHeads();
const CASE_TIMEOUT_MS = 240_000;
/**
 * Writer counts for the boundedness witness: one carrier's worth and the newcomer limit.
 * Invariant: the commits one changed head adds do not grow with the writer count. 64 and
 * 4,096 heads show it below and at the newcomer limit; the case close to `frontierBytes`
 * (70,000 heads), where scale itself is the claim, runs in the scale-verification lane
 * (#1341, test/scale/ObservationFrontierAnchors.scale.test.ts).
 */
const WRITER_COUNTS = [64, 4096];
/** Seeds for random writer counts near 4,096 (#1197, section 2e); a failing case names its seed in the title. */
const FUZZ_SEEDS = [1197, 4096, 20261117];
/** Removing a repository of thousands of heads and their anchors can outlast the default hook timeout on a slow runner. */
const CLEANUP_TIMEOUT_MS = 120_000;

afterEach(async () => {
  await fixture.dispose();
}, CLEANUP_TIMEOUT_MS);

/**
 * A test repository whose fast-import unpack limit is Git's default, whatever the host's
 * global or system configuration says: the removal cases below need their heads and
 * anchors as loose objects, and fast-import packs them when the limit is lower.
 */
async function repository(format: string): Promise<string> {
  const path = await fixture.repository(format);
  git(path, ['config', 'fastimport.unpackLimit', '100']);
  return path;
}

/** The parents a retained carrier names: the branch anchors, in branch order. */
function carrierParents(path: string, carrier: string): string[] {
  return git(path, ['rev-list', '--parents', '-n', '1', carrier]).split(/\s+/u).slice(1);
}

/** The commits a retained carrier reaches that are neither the carrier nor any head: the anchors. */
function anchorsOf(path: string, carrier: string, named: readonly string[]): string[] {
  const listed = execFileSync('git', ['rev-list', '--stdin', carrier], { cwd: path, encoding: 'utf8', input: named.map((head) => `^${head}`).join('\n'), maxBuffer: 64 * 1024 * 1024 });
  return listed.trim().split('\n').filter((oid) => oid !== '' && oid !== carrier).sort();
}

function loosePath(path: string, oid: string): string {
  return join(path, 'objects', oid.slice(0, 2), oid.slice(2));
}

describe('frontier anchors bound what one changed head costs (#1197, D2)', () => {
  it.each(WRITER_COUNTS)('adds the same few commits when one of %i writer heads changes', async (writers) => {
    const path = await repository('sha1');
    const opened = await fixture.open(path, { limit: 8, limits: WARP_SUPPORT_LIMITS });

    // One leaf anchor and one branch anchor change, and the attempt adds its one carrier.
    expect(await commitsAddedByOneChangedHead(opened, path, fixtureHeads, writers)).toBe(3);
  }, CASE_TIMEOUT_MS);
});

describe('frontier anchors over random writer counts near 4,096 (#1197, section 2e)', () => {
  it.each(FUZZ_SEEDS)('verifies, and adds 3 commits when one random head moves (seed %i)', async (seed) => {
    const rng = createRng(seed);
    const writers = rng.nextInt(3_900, 4_300);
    const path = await repository('sha1');
    const opened = await fixture.open(path, { limit: 8, limits: WARP_SUPPORT_LIMITS });
    const before = fixtureHeads.write(path, writers);
    await retained(opened, basisTree(path, 'fuzz-before', before));
    const after = [...before];
    after[rng.nextInt(0, writers)] = fixtureHeads.write(path, 1)[0] ?? '';
    const changed = basisTree(path, 'fuzz-after', after);
    const identity = await attempt(opened, changed);
    const counted = commitCount(path);

    const moved = narrowed(await opened.support.retain(request(identity, changed)), ObservationSupportRetained);

    expect(commitCount(path) - counted).toBe(3);
    expect(await opened.support.verify(identity, { basis: changed, roots: moved.roots, summary: moved.summary })).toBeNull();
  }, CASE_TIMEOUT_MS);
});

describe.each(['sha1', 'sha256'])('frontier anchors on real Git (%s)', (format) => {
  it('retains a frontier past 4,096 writers with production limits, and verifies it', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8, limits: WARP_SUPPORT_LIMITS });
    const basis = basisTree(path, 'past', fixtureHeads.write(path, 4097));

    const { identity, support } = await retained(opened, basis);

    expect(await opened.support.verify(identity, { basis, roots: support.roots, summary: support.summary })).toBeNull();
    expect(support.summary.writers).toBe(4097);
  }, CASE_TIMEOUT_MS);

  it('reuses every anchor for a second attempt over the same frontier, adding only its carrier', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8 });
    const basis = basisTree(path, 'same', fixtureHeads.write(path, 200));
    const first = await retained(opened, basis);
    const identity = await attempt(opened, basis);
    const counted = commitCount(path);

    const second = narrowed(await opened.support.retain(request(identity, basis)), ObservationSupportRetained);

    expect(commitCount(path) - counted).toBe(1);
    expect(git(path, ['rev-parse', `${second.roots.parents[0] ?? ''}^@`])).toBe(git(path, ['rev-parse', `${first.support.roots.parents[0] ?? ''}^@`]));
  });

  it('gives two clones byte-identical anchors for the same frontier', async () => {
    const clones = await Promise.all([repository(format), repository(format)]);
    fixtureHeads.restartAt(1_000_000);
    const [left = '', right = ''] = clones;
    const leftHeads = fixtureHeads.write(left, 200);
    fixtureHeads.restartAt(1_000_000);
    const rightHeads = fixtureHeads.write(right, 200);
    const leftSupport = await retained(await fixture.open(left, { limit: 8 }), basisTree(left, 'shared', leftHeads));
    const rightSupport = await retained(await fixture.open(right, { limit: 8 }), basisTree(right, 'shared', rightHeads));

    const leftAnchors = anchorsOf(left, leftSupport.support.roots.parents[0] ?? '', leftHeads);
    const rightAnchors = anchorsOf(right, rightSupport.support.roots.parents[0] ?? '', rightHeads);

    expect(rightHeads).toEqual(leftHeads);
    expect(leftAnchors.length).toBeGreaterThan(1);
    expect(rightAnchors).toEqual(leftAnchors);
  });

  it('rebuilds only the anchors a crash left missing, and verifies the result', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8 });
    const named = fixtureHeads.write(path, 5);
    const basis = basisTree(path, 'half', named);
    const first = await retained(opened, basis);
    const anchors = anchorsOf(path, first.support.roots.parents[0] ?? '', named);
    await opened.support.release(first.identity);
    const lost = anchors.filter((_anchor, index) => index % 2 === 0);
    await Promise.all(lost.map(async (anchor) => { await rm(loosePath(path, anchor)); }));
    const identity = await attempt(opened, basis);
    const counted = commitCount(path);

    const resumed = narrowed(await opened.support.retain(request(identity, basis)), ObservationSupportRetained);

    expect(lost.length).toBeGreaterThan(0);
    expect(commitCount(path) - counted).toBe(lost.length + 1);
    expect(await opened.support.verify(identity, { basis, roots: resumed.roots, summary: resumed.summary })).toBeNull();
  });

  it('reports a leaf anchor removed after retention as missing history', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8 });
    const named = fixtureHeads.write(path, 3);
    const basis = basisTree(path, 'leaf-removed', named);
    const { identity, support } = await retained(opened, basis);
    const carrier = support.roots.parents[0] ?? '';
    const leaf = anchorsOf(path, carrier, named).find((anchor) => !carrierParents(path, carrier).includes(anchor)) ?? '';
    expect(leaf).not.toBe('');
    await rm(loosePath(path, leaf));

    const verified = await opened.support.verify(identity, { basis, roots: support.roots, summary: support.summary });

    expect(verified).toEqual(new ObservationSupportFault('history-missing'));
  });

  it('reports a branch anchor that the carrier names, removed after retention, as missing history', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8 });
    const named = fixtureHeads.write(path, 3);
    const basis = basisTree(path, 'branch-removed', named);
    const { identity, support } = await retained(opened, basis);
    const carrier = support.roots.parents[0] ?? '';
    const [branch = ''] = carrierParents(path, carrier);
    expect(anchorsOf(path, carrier, named)).toContain(branch);
    expect(carrierParents(path, carrier)).toContain(branch);
    await rm(loosePath(path, branch));

    const verified = await opened.support.verify(identity, { basis, roots: support.roots, summary: support.summary });

    expect(verified).toEqual(new ObservationSupportFault('history-missing'));
  });

  it('reports a head removed after retention as missing history', async () => {
    const path = await repository(format);
    const opened = await fixture.open(path, { limit: 8 });
    const named = fixtureHeads.write(path, 3);
    const basis = basisTree(path, 'head-removed', named);
    const { identity, support } = await retained(opened, basis);
    await rm(loosePath(path, named[1] ?? ''));

    const verified = await opened.support.verify(identity, { basis, roots: support.roots, summary: support.summary });

    expect(verified).toEqual(new ObservationSupportFault('history-missing'));
  });
});

/** Parent sets for a forged carrier: everything but the branch anchors the frontier implies, in order. */
const FORGED_PARENTS: ReadonlyArray<readonly [string, (heads: readonly string[], tops: readonly string[]) => readonly string[]]> = [
  ['no parents', () => []],
  ['the heads themselves', (heads) => heads],
  ['all but one branch anchor', (_heads, tops) => tops.slice(0, -1)],
  ['the branch anchors reversed', (_heads, tops) => [...tops].reverse()],
  ['the branch anchors and one head more', (heads, tops) => [...tops, heads[0] ?? '']],
];

/**
 * An honest retention, and a carrier of the same attempt that makes the exact claim the
 * basis implies (count and digest) but names `pick`'s parents: only its parents differ.
 */
async function forgedCarrier(format: string, pick: (heads: readonly string[], tops: readonly string[]) => readonly string[]) {
  const path = await repository(format);
  const opened = await fixture.open(path, { limit: 8 });
  const named = writerCommits(path, 60);
  const basis = basisTree(path, 'forged', named);
  const { identity, support } = await retained(opened, basis);
  const tops = carrierParents(path, support.roots.parents[0] ?? '');
  const claim = new ObservationCarrierMessage({ binding: identity.binding, writers: support.summary.writers, history: support.summary.history });
  const parents = pick(named, tops).flatMap((parent) => ['-p', parent]);
  const forged = git(path, ['commit-tree', git(path, ['mktree'], ''), '-m', claim.toString(), ...parents]);
  return { path, opened, basis, identity, support, tops, forged };
}

describe.each(['sha1', 'sha256'])('a carrier with the claim its basis implies and other parents (%s, #1197)', (format) => {
  it.each(FORGED_PARENTS)('is refused by verify when it names %s', async (_name, pick) => {
    const { opened, basis, identity, support, tops, forged } = await forgedCarrier(format, pick);
    const roots = new ObservationCustodyRoots(support.roots.supports, [forged]);

    const verified = await opened.support.verify(identity, { basis, roots, summary: support.summary });

    expect(tops.length).toBeGreaterThan(2);
    expect(verified).toEqual(new ObservationSupportFault('history-mismatch'));
  });

  it.each(FORGED_PARENTS)('is not adopted by a resumed retain when it names %s', async (_name, pick) => {
    const { path, opened, basis, identity, forged } = await forgedCarrier(format, pick);
    git(path, ['update-ref', buildObservationConstructionRef(FIXTURE_GRAPH, identity.attemptId.value), forged]);

    const resumed = await opened.support.retain(request(identity, basis));

    expect(resumed).toEqual(new ObservationSupportRefused('construction-mismatch'));
  });
});
