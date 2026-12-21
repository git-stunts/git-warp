import PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeBasisWitness from '../ConeBasisWitness.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeRoot from '../ConeRoot.ts';

/** Construction fields for a `FoldedConeDelta` (#1511). */
export type FoldedConeDeltaFields = Readonly<{
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly entries: readonly PatchEntry[];
}>;

/**
 * What a bounded delta fold has produced before its witness is extended
 * (#1484, #1511): the committed record trie root, the frontier the fold
 * reached, the owned-reference mark, and the delta patch entries it folded,
 * in fold order. It is not a `ConeBasis`: it holds no `ConeBasisWitness`.
 * `witnessed` makes the basis once the witness covers the same delta.
 */
export default class FoldedConeDelta {
  readonly root: ConeRoot;
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly entries: readonly PatchEntry[];

  constructor(fields: FoldedConeDeltaFields) {
    requireRootAndFrontier(fields.root, fields.frontier);
    requireOwnedReferences(fields.ownedReferences);
    requireEntries(fields.entries);
    this.root = fields.root;
    this.frontier = fields.frontier;
    this.ownedReferences = fields.ownedReferences;
    this.entries = Object.freeze([...fields.entries]);
    Object.freeze(this);
  }

  /** The basis of this fold, with the witness that was extended across `entries`. */
  witnessed(witness: ConeBasisWitness): ConeBasis {
    return new ConeBasis({
      root: this.root, frontier: this.frontier, ownedReferences: this.ownedReferences, witness,
    });
  }
}

function requireRootAndFrontier(root: ConeRoot, frontier: ConeFrontier): void {
  if (!(root instanceof ConeRoot) || !(frontier instanceof ConeFrontier)) {
    throw new ConeRecordError('Folded cone delta needs a root and a frontier');
  }
}

function requireOwnedReferences(ownedReferences: ConeOwnedReferenceMark): void {
  if (!(ownedReferences instanceof ConeOwnedReferenceMark)) {
    throw new ConeRecordError('Folded cone delta needs an owned-reference mark');
  }
}

function requireEntries(entries: readonly PatchEntry[]): void {
  if (!Array.isArray(entries) || !entries.every((entry) => entry instanceof PatchEntry)) {
    throw new ConeRecordError('Folded cone delta needs its folded patch entries');
  }
}
