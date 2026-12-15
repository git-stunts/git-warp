import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeBasisWitness from './ConeBasisWitness.ts';
import ConeFrontier from './ConeFrontier.ts';
import ConeOwnedReferenceMark from './ConeOwnedReferenceMark.ts';
import ConeRoot from './ConeRoot.ts';

/**
 * A cone basis: the record trie root, the writer frontier whose patches it
 * folds, whether those records hold an owned graph reference fact (#1310),
 * and the optional whole-basis `[0..H]` witness summary persisted alongside
 * Layout-8 bases (#1501). Derived and clone-local, like a checkpoint head: it
 * is never transferred and can be rebuilt from writer chains.
 */
export default class ConeBasis {
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly witness: ConeBasisWitness | null;

  // eslint-disable-next-line max-params -- #1501: optional 4th witness parameter preserves existing 3-argument callers.
  constructor(
    root: ConeRoot,
    frontier: ConeFrontier,
    ownedReferences: ConeOwnedReferenceMark = ConeOwnedReferenceMark.NONE,
    witness: ConeBasisWitness | null = null,
  ) {
    requireRootAndFrontier(root, frontier);
    requireOwnedReferences(ownedReferences);
    requireWitness(witness);
    this.root = root;
    this.frontier = frontier;
    this.ownedReferences = ownedReferences;
    this.witness = witness;
    Object.freeze(this);
  }

  /** The basis of a clone that has folded nothing. */
  static empty(): ConeBasis {
    return new ConeBasis(ConeRoot.empty(), ConeFrontier.empty(), ConeOwnedReferenceMark.NONE, ConeBasisWitness.empty());
  }

  /** The patch each writer's chain is folded up to, by writer id. */
  writerHeads(): ReadonlyMap<string, string> {
    return new Map(this.frontier.entries().map(([writerId, position]) => [writerId, position.sha]));
  }

  equals(other: ConeBasis): boolean {
    return other.root.equals(this.root)
      && other.frontier.equals(this.frontier)
      && other.ownedReferences === this.ownedReferences
      && witnessesEqual(this.witness, other.witness);
  }
}

function requireRootAndFrontier(root: ConeRoot, frontier: ConeFrontier): void {
  if (!(root instanceof ConeRoot) || !(frontier instanceof ConeFrontier)) {
    throw new ConeRecordError('Cone basis needs a root and a frontier');
  }
}

function requireOwnedReferences(ownedReferences: ConeOwnedReferenceMark): void {
  if (!(ownedReferences instanceof ConeOwnedReferenceMark)) {
    throw new ConeRecordError('Cone basis needs an owned-reference mark');
  }
}

function requireWitness(witness: ConeBasisWitness | null): void {
  if (witness !== null && !(witness instanceof ConeBasisWitness)) {
    throw new ConeRecordError('Cone basis witness must be a ConeBasisWitness or null');
  }
}

function witnessesEqual(left: ConeBasisWitness | null, right: ConeBasisWitness | null): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.equals(right);
}
