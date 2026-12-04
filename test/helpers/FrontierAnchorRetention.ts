import { execFileSync } from 'node:child_process';
import ObservationAdmitted from '../../src/domain/services/custody/ObservationAdmitted.ts';
import type ObservationCustodyIdentity from '../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import ObservationDependencyClaim from '../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationSupportRetained from '../../src/domain/services/custody/ObservationSupportRetained.ts';
import type GitCasObservationSupportAdapter from '../../src/infrastructure/adapters/GitCasObservationSupportAdapter.ts';
import type FixtureHeads from './FixtureHeads.ts';
import { type OpenedCustody, basisTree, narrowed, readBindings, stream } from './ObservationCustodyFixture.ts';

/** Room for one object type per line over the 70,000-writer repository of the scale lane. */
const LISTING_BUFFER_BYTES = 64 * 1024 * 1024;

/** Every commit object in the repository, reachable or not. */
export function commitCount(path: string): number {
  const listed = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check=%(objecttype)'], { cwd: path, encoding: 'utf8', maxBuffer: LISTING_BUFFER_BYTES });
  return listed.split('\n').filter((type) => type === 'commit').length;
}

/** Admits a read attempt over `basis` and returns its identity. */
export async function attempt(opened: OpenedCustody, basis: string): Promise<ObservationCustodyIdentity> {
  return narrowed(await opened.service.begin(readBindings(basis)), ObservationAdmitted).attempt.identity;
}

/** A support request for `basis` with no dependencies. */
export function request(identity: ObservationCustodyIdentity, basis: string): Parameters<GitCasObservationSupportAdapter['retain']>[0] {
  return { identity, basis, claim: ObservationDependencyClaim.NONE, dependencies: stream([]), isCancelled: () => false };
}

/** Admits an attempt over `basis` and retains its support. */
export async function retained(opened: OpenedCustody, basis: string): Promise<{ readonly identity: ObservationCustodyIdentity; readonly support: ObservationSupportRetained }> {
  const identity = await attempt(opened, basis);
  return { identity, support: narrowed(await opened.support.retain(request(identity, basis)), ObservationSupportRetained) };
}

/**
 * The commits that retaining a frontier of `writers` heads adds once its last head changed,
 * after the frontier was retained once before (#1197, D2). Frontier anchors bound it at 3:
 * one leaf anchor, one branch anchor and the attempt's carrier, whatever the writer count.
 */
export async function commitsAddedByOneChangedHead(opened: OpenedCustody, path: string, heads: FixtureHeads, writers: number): Promise<number> {
  const before = heads.write(path, writers);
  await retained(opened, basisTree(path, 'before', before));
  const after = [...before];
  after[writers - 1] = heads.write(path, 1)[0] ?? '';
  const changed = basisTree(path, 'after', after);
  const identity = await attempt(opened, changed);
  const counted = commitCount(path);
  narrowed(await opened.support.retain(request(identity, changed)), ObservationSupportRetained);
  return commitCount(path) - counted;
}
