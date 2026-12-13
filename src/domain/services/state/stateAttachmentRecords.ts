/**
 * Builds the visible attachment records a WarpState projects from its
 * legacy property registers.
 *
 * @module domain/services/state/stateAttachmentRecords
 */

import type { LWWRegister } from '../../crdt/LWW.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import AttachmentKey from '../../graph/AttachmentKey.ts';
import AttachmentRecord from '../../graph/AttachmentRecord.ts';
import AttachmentSchemaVersion from '../../graph/AttachmentSchemaVersion.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import NodeRecord from '../../graph/NodeRecord.ts';
import { tryDecodeEdgePropKey, decodePropKey, encodeEdgeKey, isEdgePropKey } from '../KeyCodec.ts';
import type { PropValue } from '../../types/PropValue.ts';
import type WarpState from './WarpState.ts';

/** Builds a visible attachment record from a legacy property map entry. */
export function attachmentRecordForProperty(
  state: WarpState,
  propKey: string,
  register: LWWRegister<PropValue>,
): AttachmentRecord | null {
  if (isEdgePropKey(propKey)) {
    return edgeAttachmentRecordForProperty(state, propKey, register);
  }
  return nodeAttachmentRecordForProperty(state, propKey, register);
}

/** Builds a node-owned attachment record from a legacy node property. */
function nodeAttachmentRecordForProperty(
  state: WarpState,
  propKey: string,
  register: LWWRegister<PropValue>,
): AttachmentRecord | null {
  const decoded = decodePropKey(propKey);
  if (register.cleared || state.isStaleNodeRegister(decoded.nodeId, register)) {
    return null;
  }
  const owner = state.getNodeRecord(decoded.nodeId);
  if (owner === null) {
    return null;
  }
  return new AttachmentRecord({
    owner,
    key: new AttachmentKey(decoded.propKey),
    value: register.value,
    schemaVersion: AttachmentSchemaVersion.current(),
  });
}

/** Builds an edge-owned attachment record from a legacy edge property. */
function edgeAttachmentRecordForProperty(
  state: WarpState,
  propKey: string,
  register: LWWRegister<PropValue>,
): AttachmentRecord | null {
  const decoded = tryDecodeEdgePropKey(propKey);
  if (decoded === null || !isEdgeAttachmentVisible(state, decoded, register)) {
    return null;
  }
  return new AttachmentRecord({
    owner: EdgeRecord.fromLegacyEdge(decoded),
    key: new AttachmentKey(decoded.propKey),
    value: register.value,
    schemaVersion: AttachmentSchemaVersion.current(),
  });
}

function isEdgeAttachmentVisible(
  state: WarpState,
  decoded: NonNullable<ReturnType<typeof tryDecodeEdgePropKey>>,
  register: LWWRegister<PropValue>,
): boolean {
  const edgeKey = encodeEdgeKey(decoded.from, decoded.to, decoded.label);
  if (register.cleared || state.isStaleEdgeRegister(edgeKey, register)) {
    return false;
  }
  return state.edgeAlive.contains(edgeKey) && endpointsVisible(state, decoded.from, decoded.to);
}

/** Both endpoints must be visible before an edge-owned attachment can be read. */
function endpointsVisible(state: WarpState, from: string, to: string): boolean {
  return state.hasNodeRecord(from) && state.hasNodeRecord(to);
}

/** Compares attachment records by deterministic owner/key order. */
export function compareAttachmentRecords(left: AttachmentRecord, right: AttachmentRecord): number {
  return compareStrings(attachmentRecordSortKey(left), attachmentRecordSortKey(right));
}

/** Returns the deterministic sort key for an attachment record. */
function attachmentRecordSortKey(record: AttachmentRecord): string {
  if (record.owner instanceof NodeRecord) {
    return `node:${record.owner.id.toString()}:${record.key.toString()}`;
  }
  return `edge:${record.owner.id.toString()}:${record.key.toString()}`;
}
