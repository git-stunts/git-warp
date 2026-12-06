import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeFrontier from './ConeFrontier.ts';
import ConeOwnedReferenceMark from './ConeOwnedReferenceMark.ts';
import ConeRoot from './ConeRoot.ts';

/**
 * A cone basis: the record trie root, the writer frontier whose patches it
 * folds, and whether those records hold an owned graph reference fact
 * (#1310). Derived and clone-local, like a checkpoint head: it is never
 * transferred and can be rebuilt from writer chains.
 */
export default class ConeBasis {
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;

  constructor(root: ConeRoot, frontier: ConeFrontier, ownedReferences: ConeOwnedReferenceMark = ConeOwnedReferenceMark.NONE) {
    if (!(root instanceof ConeRoot) || !(frontier instanceof ConeFrontier)) {
      throw new ConeRecordError('Cone basis needs a root and a frontier');
    }
    if (!(ownedReferences instanceof ConeOwnedReferenceMark)) {
      throw new ConeRecordError('Cone basis needs an owned-reference mark');
    }
    this.root = root;
    this.frontier = frontier;
    this.ownedReferences = ownedReferences;
    Object.freeze(this);
  }

  /** The basis of a clone that has folded nothing. */
  static empty(): ConeBasis {
    return new ConeBasis(ConeRoot.empty(), ConeFrontier.empty());
  }

  /** The patch each writer's chain is folded up to, by writer id. */
  writerHeads(): ReadonlyMap<string, string> {
    return new Map(this.frontier.entries().map(([writerId, position]) => [writerId, position.sha]));
  }

  equals(other: ConeBasis): boolean {
    return other.root.equals(this.root) && other.frontier.equals(this.frontier) && other.ownedReferences === this.ownedReferences;
  }
}
