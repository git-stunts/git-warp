import { compareStrings } from '../../../utils/StringComparison.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';

/** Checks whether `ancestorSha` is a first-parent/DAG ancestor of `descendantSha`. */
export type AncestryOracle = (ancestorSha: string, descendantSha: string) => Promise<boolean>;

/** Strict partial-order relation between two writer-frontier maps (#1479). */
export type FrontierRelation = 'identical' | 'strictly-dominates' | 'strictly-dominated' | 'incomparable';

/** Compares `candidate` against `current` under the writer-chain dominance partial order (#1479). */
export async function compareFrontiers(
  candidate: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
  isAncestor: AncestryOracle,
): Promise<FrontierRelation> {
  if (mapsIdentical(candidate, current)) {
    return 'identical';
  }
  const candidateCovers = await frontierCovers(candidate, current, isAncestor);
  if (candidateCovers) {
    return 'strictly-dominates';
  }
  const currentCovers = await frontierCovers(current, candidate, isAncestor);
  return currentCovers ? 'strictly-dominated' : 'incomparable';
}

/**
 * Computes the least upper bound `left ⊔ right` of two writer frontiers under
 * writer-chain ancestry, or returns `ConeWriterDivergedObstruction` when any
 * writer has diverged commits without an ancestry relation (#1483).
 */
export async function joinFrontiers(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
  isAncestor: AncestryOracle,
): Promise<ReadonlyMap<string, string> | ConeWriterDivergedObstruction> {
  const joined = new Map<string, string>(left);
  for (const [writerId, rightSha] of [...right].sort(([a], [b]) => compareStrings(a, b))) {
    const leftSha = joined.get(writerId);
    const tip = leftSha === undefined || leftSha === rightSha
      ? rightSha
      : await pickDescendantTip(writerId, { left: leftSha, right: rightSha }, isAncestor);
    if (tip instanceof ConeWriterDivergedObstruction) {
      return tip;
    }
    joined.set(writerId, tip);
  }
  return new Map([...joined].sort(([a], [b]) => compareStrings(a, b)));
}

async function pickDescendantTip(
  writerId: string,
  tips: Readonly<{ readonly left: string; readonly right: string }>,
  isAncestor: AncestryOracle,
): Promise<string | ConeWriterDivergedObstruction> {
  if (await isAncestor(tips.left, tips.right)) {
    return tips.right;
  }
  if (await isAncestor(tips.right, tips.left)) {
    return tips.left;
  }
  return new ConeWriterDivergedObstruction({ writerId, foldedSha: tips.left, tipSha: tips.right });
}

function mapsIdentical(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [writer, sha] of left) {
    if (right.get(writer) !== sha) {
      return false;
    }
  }
  return true;
}

/** True iff every writer in `covered` is present in `coverer` at the same or descendant commit. */
async function frontierCovers(
  coverer: ReadonlyMap<string, string>,
  covered: ReadonlyMap<string, string>,
  isAncestor: AncestryOracle,
): Promise<boolean> {
  for (const [writer, neededSha] of covered) {
    const actualSha = coverer.get(writer);
    if (actualSha === undefined) {
      return false;
    }
    if (actualSha !== neededSha && !await isAncestor(neededSha, actualSha)) {
      return false;
    }
  }
  return true;
}
