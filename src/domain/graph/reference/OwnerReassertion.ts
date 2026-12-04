import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import EdgeRecord from '../EdgeRecord.ts';
import type NodeId from '../NodeId.ts';
import NodeRecord from '../NodeRecord.ts';
import type { ReferenceOwner } from './OwnershipFact.ts';

/**
 * The minimum structural closure that an owned attach reasserts (#819, #1200
 * ruling amendment 2 and M3): the owner node; or the owner edge with its
 * exact endpoint bindings and both endpoint nodes.
 *
 * The writer that admits the attach mints one fresh membership dot for each
 * element when it commits the patch, so each dot has one attributable
 * source. Replaying the patch applies the same dots again and adds none, and
 * materialization never mints a dot. Reassertion adds membership only: it
 * does not restore reclaimed properties or unrelated incident edges.
 */
export default class OwnerReassertion {
  readonly nodes: readonly NodeId[];
  readonly edge: EdgeRecord | null;

  private constructor(nodes: readonly NodeId[], edge: EdgeRecord | null) {
    this.nodes = Object.freeze([...nodes]);
    this.edge = edge;
    Object.freeze(this);
  }

  /** The closure that an owned attach to `owner` reasserts. */
  static of(owner: ReferenceOwner): OwnerReassertion {
    if (owner instanceof NodeRecord) {
      return new OwnerReassertion([owner.id], null);
    }
    if (owner instanceof EdgeRecord) {
      const endpoints = owner.from.equals(owner.to) ? [owner.from] : [owner.from, owner.to];
      return new OwnerReassertion(endpoints, owner);
    }
    throw new GraphReferenceError('An owner is a node record or an edge record', 'E_GRAPH_REFERENCE_INVALID');
  }
}
