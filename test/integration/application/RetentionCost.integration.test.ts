import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import ObservationAdmitted from '../../../src/domain/services/custody/ObservationAdmitted.ts';
import ObservationPrepared from '../../../src/domain/services/custody/ObservationPrepared.ts';
import RetainedObservation from '../../../src/domain/services/custody/RetainedObservation.ts';
import ObservationCustodyFixture, {
  basisTree, narrowed, readBindings, readCore, sources, writerCommits,
} from '../../helpers/ObservationCustodyFixture.ts';
import RepositoryObjectCensus from '../../helpers/RepositoryObjectCensus.ts';
import CountingObservationCustody from '../../helpers/CountingObservationCustody.ts';
import FixedObservationAttemptSource from '../../helpers/FixedObservationAttemptSource.ts';
import ReservationRouteDepth from '../../helpers/ReservationRouteDepth.ts';
import { disposeWarpFixtures, git, open, repository, retained, tip } from '../../helpers/WarpWriteFixture.ts';

/**
 * #1080 cost witness: the loose objects and refs one retained operation adds
 * to the user's repository. git-cas 7.1.0 wrote about 301 per write and 214 per
 * read.
 *
 * A write's count is not bounded by a small constant (#1332). The write moves
 * its attempt through four reservation-index updates (reserve, prepare, arm,
 * settle), and each update rewrites one tree per level on the attempt's path in
 * the git-cas index trie. The attempt's level is one more than the longest
 * prefix its key's SHA-256 route shares with an earlier key's route, so a write
 * costs a key-independent base plus 4 objects per level. Routes have 64 digits,
 * so the only universal bound is the base plus 4 times 64, about the 7.1.0
 * count; that depth needs a 252-bit route collision. For random attempt ids
 * among n earlier keys, a level above k has probability at most n / 16^k, so
 * an observed maximum is a sample, never a bound: one random write at this
 * scale reached level 4, 67 objects, above the old observed ceiling of 64.
 *
 * So this witness fixes the attempt ids. They are chosen to share long route
 * prefixes and reach levels 1 to 8, deeper than random ids reach in practice
 * (level 8 among 400 keys has probability about 1 in 670,000 for one write).
 * It checks that every write costs the same base plus 4 objects per level, and
 * that the base stays under its ceiling. A return to full-depth records (7.1.0)
 * or any other per-level cost fails the first check; any new object in every
 * write fails the second.
 */
/** Reservation-index updates per retained write, each rewriting one tree per trie level. */
const LEDGER_OBJECTS_PER_LEVEL = 4;
/** Objects a write at this scale adds besides its ledger path: #1332 baseline 51 + 1 canonical witness blob per Layout-8 basis tree (#1501). */
const WRITE_BASE_CEILING = 52;
/**
 * Attempt ids of the 24 operations of each witness, the warm-up first, found by a seeded search
 * (`retention-cost-1332:<write>:<trial>`) for the trie level after each id.
 */
const ATTEMPT_IDS: readonly string[] = [
  '6f2c40e6346110d4de22fd7fc69a8bf9', 'e6c3652d3376b1592a325a717b43db35', 'f0c8d11094e76e5dd515342e58a20060',
  '2e9db796e248d3614442f34919076b2d', 'daaa74c8bc6b83c4ef45f49b15ccfa9d', 'f7b2672005a239c03f628a5096c0dbfe',
  '7a02efa6ecbdff7920a4f7eb88de28d9', '2625e2717e119f3f4c0aa5e31e80e9b5', '79c35275df71f5c8fe16b7e0d8468703',
  '8cb8ddf1111dbca9275ddd479bc74b14', 'b2dd81a4e7bb8d28232ef3a625e09160', '2a70a94308e1cd74bfeaf0391d8d5eb5',
  'b8f44daade8391c4e062f3d0708a6eea', '8114b53579f117666c6b5d5745a62dca', '34f110b5691ce6b9797493156266da21',
  'a62e59c36a2fa61f6759690a6598bcc2', 'ae1778495edc205cf499041555a4127b', 'f2d6c88712853b971eab0029458c446a',
  'b8b9edbd21c082729cb1e73b643d0ee3', 'bb7acb31ce49008251971c27db9f9c3a', 'b56a9cecee4375fbf3ba8d5320c40c83',
  '8d605e04ef66b460b649930eea4c3535', '008fd79cde8e4a5ba799acbf5912720b', 'f417e56427e47e946468f049007d399b',
];
/**
 * The trie level of each measured attempt, after the warm-up. Each witness uses a fresh repository,
 * so its reservation index holds only these keys and the levels are the same for writes and reads.
 */
const ATTEMPT_LEVELS: readonly number[] = [1, 2, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5, 3, 4, 5, 6, 4, 5, 6, 7, 8, 8];
/** Objects a read at this scale adds besides its ledger path: 23, measured with the fixed attempt ids (#1356). */
const READ_BASE_CEILING = 23;
/** Ledger transitions per retained read: reserve, prepare, settle. The witness counts them and checks this. */
const READ_LEDGER_TRANSITIONS = 3;
/** Each retained operation keeps exactly one permanent custody pin. */
const REFS_PER_OPERATION = 1;
const OPERATIONS = 24;
/** The first operation also creates the graph's refs, namespace policy and ledger, so it is left out. */
const WARM_UP = 1;
/** Writes before the garbage collection check; each leaves at least this much garbage. */
const GC_WRITES = 24;
const GARBAGE_PER_WRITE_FLOOR = 15;
/**
 * Fixed object ages and absolute prune dates stand in for elapsed time, so no
 * check reads the wall clock: every loose object is stamped 2026-01-01, then
 * pruned against a date before it (inside the window) or after it (outside).
 */
const OBJECT_MTIME_SECONDS = 1_767_225_600;
const EXPIRY_BEFORE_MTIME = '2025-12-18 00:00:00 +0000';
const EXPIRY_AFTER_MTIME = '2026-01-15 00:00:00 +0000';
const CASE_TIMEOUT_MS = 300_000;
/** A fixed clock: these checks count objects and never depend on elapsed time. */
const FIXED_CLOCK = { clock: (): number => 1_700_000_000_000 };

const fixture = new ObservationCustodyFixture();
const copies: string[] = [];

afterEach(async () => {
  await disposeWarpFixtures();
  await fixture.dispose();
  await Promise.all(copies.splice(0).map(async (path) => await rm(path, { recursive: true, force: true })));
});

/** A copy of `path` that nothing writes to, so pruning it races no writer. */
async function idleCopy(path: string): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), 'warp-gc-copy-'));
  copies.push(copy);
  await cp(path, copy, { recursive: true });
  return copy;
}

type Cost = { readonly objects: number; readonly refs: number };

/** The loose objects and refs each of `count` operations added after warm-up. */
async function costs(census: RepositoryObjectCensus, count: number, operation: (index: number) => Promise<void>): Promise<Cost[]> {
  const measured: Cost[] = [];
  for (let index = 1; index <= count; index++) {
    const objects = census.counts().loose;
    const refs = census.refCount();
    await operation(index);
    if (index > WARM_UP) {
      measured.push({ objects: census.counts().loose - objects, refs: census.refCount() - refs });
    }
  }
  return measured;
}

describe('retained operation cost (#1080)', () => {
  it('costs each retained write one base plus 4 objects per trie level of its attempt, with one permanent ref', async () => {
    const path = await repository();
    const census = new RepositoryObjectCensus(path);
    const unused = [...ATTEMPT_IDS];
    const minted: string[] = [];
    const attempts = (): string => {
      const id = unused.shift();
      if (id === undefined) {
        throw new Error('The witness wrote more attempts than it has ids');
      }
      minted.push(id);
      return id;
    };
    const writer = (await open(path, { ...FIXED_CLOCK, attempts })).as('alice');

    const measured = await costs(census, OPERATIONS, async (index) => {
      retained(await writer.execute(intent.node.add({ subject: `node:${index}` })));
      expect(minted).toHaveLength(index);
    });

    const trie = new ReservationRouteDepth();
    const levels = minted.map((id) => trie.insert(id)).slice(WARM_UP);
    expect(levels).toEqual(ATTEMPT_LEVELS);
    const bases = measured.map((cost, index) => cost.objects - LEDGER_OBJECTS_PER_LEVEL * (levels[index] ?? 0));
    expect(bases).toEqual(bases.map(() => bases[0]));
    expect(bases[0]).toBeLessThanOrEqual(WRITE_BASE_CEILING);
    expect(measured.map((cost) => cost.refs)).toEqual(measured.map(() => REFS_PER_OPERATION));
  }, CASE_TIMEOUT_MS);

  // Oracle (#1356): the same model as the write witness. A read moves its attempt through ledger
  // transitions, each one update of the reservation index that rewrites one tree per trie level,
  // so a read costs a base plus (transitions x level) objects. The transitions are counted, not
  // assumed, and the attempt ids are fixed, so every run of this case gives the same counts.
  it('costs each retained read one base plus one object per ledger transition and trie level, with one permanent ref', async () => {
    const path = await fixture.repository('sha1');
    const census = new RepositoryObjectCensus(path);
    const attempts = new FixedObservationAttemptSource(ATTEMPT_IDS);
    const ledgers: CountingObservationCustody[] = [];
    const { service } = await fixture.open(path, {
      limit: OPERATIONS,
      attempts,
      wrap: (custody) => {
        const counting = new CountingObservationCustody(custody);
        ledgers.push(counting);
        return counting;
      },
    });
    const [ledger] = ledgers;
    if (ledger === undefined) {
      throw new Error('The fixture did not wrap the custody port');
    }
    const heads = writerCommits(path, 3);
    const bases = Array.from({ length: OPERATIONS }, (_, index) => basisTree(path, `read ${index + 1}`, heads));
    const transitions: number[] = [];

    const measured = await costs(census, OPERATIONS, async (index) => {
      const before = ledger.transitions;
      const attempt = narrowed(await service.begin(readBindings(bases[index - 1] ?? '')), ObservationAdmitted).attempt;
      narrowed(await service.prepare(attempt, sources()), ObservationPrepared);
      narrowed(await service.settle(attempt, { core: readCore(`read ${index}`), publication: null }), RetainedObservation);
      transitions.push(ledger.transitions - before);
    });

    const trie = new ReservationRouteDepth();
    const levels = attempts.minted.map((id) => trie.insert(id)).slice(WARM_UP);
    expect(levels).toEqual(ATTEMPT_LEVELS);
    const transitionsPerRead = transitions.slice(WARM_UP);
    expect(transitionsPerRead).toEqual(transitionsPerRead.map(() => READ_LEDGER_TRANSITIONS));
    const readBases = measured.map((cost, index) => cost.objects - READ_LEDGER_TRANSITIONS * (levels[index] ?? 0));
    expect(readBases).toEqual(readBases.map(() => readBases[0]));
    expect(readBases[0]).toBeLessThanOrEqual(READ_BASE_CEILING);
    expect(measured.map((cost) => cost.refs)).toEqual(measured.map(() => REFS_PER_OPERATION));
  }, CASE_TIMEOUT_MS);

  it('packs garbage into a cruft pack inside gc.pruneExpire and removes it outside, under git gc --cruft', async () => {
    const path = await repository();
    const warp = await open(path, FIXED_CLOCK);
    for (let index = 1; index <= GC_WRITES; index++) {
      retained(await warp.as('alice').execute(intent.node.add({ subject: `node:${index}` })));
    }
    await warp.close();
    const inWindow = await idleCopy(path);
    const expired = await idleCopy(path);
    for (const copy of [inWindow, expired]) {
      // Only loose objects carry a stamped age, so the check needs every object loose before GC.
      expect(new RepositoryObjectCensus(copy).counts().packs).toBe(0);
      new RepositoryObjectCensus(copy).stampLoose(OBJECT_MTIME_SECONDS);
    }
    const garbage = new RepositoryObjectCensus(inWindow).unreachableCount();
    const refs = new RepositoryObjectCensus(inWindow).refCount();

    git(inWindow, ['-c', `gc.pruneExpire=${EXPIRY_BEFORE_MTIME}`, 'gc', '--cruft', '--quiet']);
    git(expired, ['-c', `gc.pruneExpire=${EXPIRY_AFTER_MTIME}`, 'gc', '--cruft', '--quiet']);

    expect(garbage).toBeGreaterThanOrEqual(GARBAGE_PER_WRITE_FLOOR * GC_WRITES);
    const kept = new RepositoryObjectCensus(inWindow);
    expect(kept.counts().loose).toBe(0);
    expect(kept.cruftPacks()).toBe(1);
    expect(kept.unreachableCount()).toBe(garbage);
    const pruned = new RepositoryObjectCensus(expired);
    expect(pruned.counts().loose).toBe(0);
    expect(pruned.unreachableCount()).toBe(0);
    for (const copy of [inWindow, expired]) {
      expect(new RepositoryObjectCensus(copy).refCount()).toBe(refs);
      expect(git(copy, ['fsck', '--connectivity-only', '--no-dangling', '--no-progress'])).toBe('');
      expect(git(copy, ['cat-file', '-t', tip(path, 'alice') ?? ''])).toBe('commit');
    }
  }, CASE_TIMEOUT_MS);
});
