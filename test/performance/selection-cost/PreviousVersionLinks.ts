import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import type ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeWriteBasis from '../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../src/domain/services/cone/ConeWriteTargets.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';

/** Whether the measured `src/` records previous-version links (#1334); a baseline from before them does not. */
function recordsLinks(): boolean {
  return Reflect.has(ConeWriteBasis.prototype, 'nodePropertyPrevious');
}

/**
 * `entry` with the previous-version link on each node property set, as a Warp
 * write lowers it from the records that `reader` holds before the write. The
 * workloads mint bare operations, so without this the ledger would not count
 * the bytes of the links.
 */
export default async function withPreviousVersionLinks(entry: PatchEntry, reader: ConeReader): Promise<PatchEntry> {
  const registerNodes = entry.patch.ops.flatMap((op) => (op instanceof NodePropSet ? [op.node] : []));
  if (registerNodes.length === 0 || !recordsLinks()) {
    return entry;
  }
  const basis = await ConeWriteBasis.capture({
    reader, basis: ConeBasis.empty(), targets: new ConeWriteTargets({ nodes: [], edges: [], registerNodes }), policy: 'warn',
  });
  const ops = entry.patch.ops.map((op) => (op instanceof NodePropSet
    ? new NodePropSet({ node: op.node, key: op.key, value: op.value, previous: basis.nodePropertyPrevious(op.node, op.key) })
    : op));
  const { schema, writer, lamport, context, reads, writes, entityAdmissions, observedFrontier } = entry.patch;
  return new PatchEntry({ sha: entry.sha, patch: new Patch({ schema, writer, lamport, context, ops, reads, writes, entityAdmissions, observedFrontier }) });
}
