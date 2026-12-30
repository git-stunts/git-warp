import ConeRecordError from '../../errors/ConeRecordError.ts';
import RetainedGraphError from '../../errors/RetainedGraphError.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import type OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/**
 * The fail-closed steps that turn a selection index's records into edges (#816 S2, #1288):
 * a marked block's members, the edges each member names that the index selects, and each
 * named edge's record. Every refusal is `E_CONE_RECORD_CORRUPT`. The whole-index reader and
 * the bounded edges-around pager (#1052) share these steps.
 */
export default class ConeSelectionMembership {
  /** The members of a marked block; a directory that marks a block without members is corrupt. */
  static members(blocks: ConeRecordSnapshot, empty: OrdinalBitmapBlock): readonly GraphOrdinal[] {
    const members = blocks.selectionBlock(empty.index, empty.chunk, empty.block);
    if (members === null || members.cardinality === 0) {
      throw new ConeRecordError('Selection directory marks a block whose record has no members', {
        code: 'E_CONE_RECORD_CORRUPT', context: { index: empty.index.toString(), chunk: empty.chunk.toString(), block: empty.block },
      });
    }
    return members.ordinals();
  }

  /**
   * The edges `ordinal` tagged that `index` selects. The fold put the member in this index
   * for one of them, so a member that tagged none is corrupt.
   */
  static incidentOwners(page: OrdinalAddressPage, ordinal: GraphOrdinal, index: SelectionIndex): readonly string[] {
    const owners = ConeSelectionMembership.taggedOwners(page, ordinal, index);
    const incident = owners.filter((edgeKey) => index.selects(edgeKey));
    if (incident.length === 0) {
      throw new ConeRecordError('Selection index names a member whose edges its subject does not select', {
        code: 'E_CONE_RECORD_CORRUPT', context: { index: index.toString(), ordinal: ordinal.toString(), owners: owners.join(', ') },
      });
    }
    return incident;
  }

  /** Every element `ordinal` tagged; an address refusal is a corrupt index, with the refusal kept as its cause. */
  static taggedOwners(page: OrdinalAddressPage, ordinal: GraphOrdinal, index: SelectionIndex): readonly string[] {
    try {
      return page.owners(ordinal);
    } catch (error) {
      if (!(error instanceof RetainedGraphError)) {
        throw error;
      }
      const corrupt = new ConeRecordError('Selection index names a member its address page does not resolve', {
        code: 'E_CONE_RECORD_CORRUPT', context: { index: index.toString(), ordinal: ordinal.toString(), cause: error.code },
      });
      corrupt.cause = error;
      throw corrupt;
    }
  }

  /** The record of an edge the index names. The fold took each member from that record, so a store without it is corrupt. */
  static requireEdge(records: ConeRecordSnapshot, edgeKey: string, index: SelectionIndex): ConeEdgeRecord {
    const edge = records.storedEdge(edgeKey);
    if (edge === null) {
      throw new ConeRecordError('Selection index names an edge whose record is absent', {
        code: 'E_CONE_RECORD_CORRUPT', context: { index: index.toString(), edgeKey },
      });
    }
    return edge;
  }
}
