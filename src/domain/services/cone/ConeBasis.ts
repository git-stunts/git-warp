import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeBasisWitness from './ConeBasisWitness.ts';
import ConeFrontier from './ConeFrontier.ts';
import ConeOwnedReferenceMark from './ConeOwnedReferenceMark.ts';
import ConeRoot from './ConeRoot.ts';

/** Construction fields for a `ConeBasis`; `ownedReferences` defaults to `ConeOwnedReferenceMark.NONE`. */
export type ConeBasisFields = Readonly<{
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences?: ConeOwnedReferenceMark;
  readonly witness: ConeBasisWitness;
}>;

/**
 * A cone basis: the record trie root, the writer frontier whose patches it
 * folds, whether those records hold an owned graph reference fact (#1310),
 * and the whole-basis `[0..H]` witness summary persisted alongside Layout-8
 * bases (#1501). A basis always holds its witness (#1511). Derived and
 * clone-local, like a checkpoint head: it is never transferred and can be
 * rebuilt from writer chains.
 */
export default class ConeBasis {
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly witness: ConeBasisWitness;

  constructor(fields: ConeBasisFields) {
    const ownedReferences = fields.ownedReferences ?? ConeOwnedReferenceMark.NONE;
    requireRootAndFrontier(fields.root, fields.frontier);
    requireOwnedReferences(ownedReferences);
    requireWitness(fields.witness);
    this.root = fields.root;
    this.frontier = fields.frontier;
    this.ownedReferences = ownedReferences;
    this.witness = fields.witness;
    Object.freeze(this);
  }

  /** The basis of a clone that has folded nothing. */
  static empty(): ConeBasis {
    return new ConeBasis({ root: ConeRoot.empty(), frontier: ConeFrontier.empty(), witness: ConeBasisWitness.empty() });
  }

  /** The patch each writer's chain is folded up to, by writer id. */
  writerHeads(): ReadonlyMap<string, string> {
    return new Map(this.frontier.entries().map(([writerId, position]) => [writerId, position.sha]));
  }

  equals(other: ConeBasis): boolean {
    return other.root.equals(this.root)
      && other.frontier.equals(this.frontier)
      && other.ownedReferences === this.ownedReferences
      && other.witness.equals(this.witness);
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

function requireWitness(witness: ConeBasisWitness): void {
  if (!(witness instanceof ConeBasisWitness)) {
    throw new ConeRecordError('Cone basis needs a ConeBasisWitness');
  }
}
