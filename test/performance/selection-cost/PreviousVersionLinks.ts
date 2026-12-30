import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import type ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeWriteBasis from '../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../src/domain/services/cone/ConeWriteTargets.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';

/** Whether the measured `src/` records previous-version links (#1334); a baseline from before them does not. */
function recordsLinks(): boolean {
  return Reflect.has(ConeWriteBasis.prototype, 'nodePropertyPrevious');
}

/** `op` with the link that `basis` gives it, when it sets or clears a node property. */
function linkedOp(op: PatchOp, basis: ConeWriteBasis): PatchOp {
  if (op instanceof NodePropSet) {
    return new NodePropSet({ node: op.node, key: op.key, value: op.value, previous: basis.nodePropertyPrevious(op.node, op.key) });
  }
  return op instanceof PropertyClear
    ? new PropertyClear({ node: op.node, key: op.key, previous: basis.nodePropertyPrevious(op.node, op.key) })
    : op;
}

/**
 * `entry` with the previous-version link on each node property set and clear, as a Warp
 * write lowers it from the records that `reader` holds before the write. The
 * workloads mint bare operations, so without this the ledger would not count
 * the bytes of the links.
 */
export default async function withPreviousVersionLinks(entry: PatchEntry, reader: ConeReader): Promise<PatchEntry> {
  const registerNodes = entry.patch.ops.flatMap((op) => (op instanceof NodePropSet || op instanceof PropertyClear ? [op.node] : []));
  if (registerNodes.length === 0 || !recordsLinks()) {
    return entry;
  }
  const basis = await ConeWriteBasis.capture({
    reader, basis: ConeBasis.empty(), targets: new ConeWriteTargets({ nodes: [], edges: [], registerNodes }), policy: 'warn',
  });
  const ops = entry.patch.ops.map((op) => linkedOp(op, basis));
  const { schema, writer, lamport, context, reads, writes, entityAdmissions, observedFrontier } = entry.patch;
  return new PatchEntry({ sha: entry.sha, patch: new Patch({ schema, writer, lamport, context, ops, reads, writes, entityAdmissions, observedFrontier }) });
}
