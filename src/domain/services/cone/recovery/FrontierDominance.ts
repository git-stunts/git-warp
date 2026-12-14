/** Checks whether `ancestorSha` is a first-parent/DAG ancestor of `descendantSha`. */
export type AncestryOracle = (ancestorSha: string, descendantSha: string) => Promise<boolean>;

/** Strict partial-order relation between two writer-frontier maps (#1479). */
export type FrontierRelation = 'identical' | 'strictly-dominates' | 'strictly-dominated' | 'incomparable';

/** Compares `candidate` against `current` under the writer-chain dominance partial order (#1479). */
export async function compareFrontiers(
  _candidate: ReadonlyMap<string, string>,
  _current: ReadonlyMap<string, string>,
  _isAncestor: AncestryOracle,
): Promise<FrontierRelation> {
  return await Promise.resolve('incomparable');
}
