import type Warp from './Warp.ts';
import type Strand from './Strand.ts';
import WarpError from '../domain/errors/WarpError.ts';

/** Internal handoff from the strand producer to the Warp that owns its read lifetime. */
const ISSUERS = new WeakMap<Warp, (strandId: string) => Strand>();

export function bindStrandIssuer(warp: Warp, issue: (strandId: string) => Strand): void {
  ISSUERS.set(warp, issue);
}

export function issuedStrand(warp: Warp, strandId: string): Strand {
  const issue = ISSUERS.get(warp);
  if (issue === undefined) { throw new WarpError('A strand requires an opened Warp', 'E_WARP_CLOSED'); }
  return issue(strandId);
}
