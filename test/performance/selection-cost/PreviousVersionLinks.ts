import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import type ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeWriteBasis from '../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../src/domain/services/cone/ConeWriteTargets.ts';
import { normalizeRawOp } from '../../../src/domain/services/OpNormalizer.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgePropSet from '../../../src/domain/types/ops/EdgePropSet.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import PropSet from '../../../src/domain/types/ops/PropSet.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import type { EventId } from '../../../src/domain/utils/EventId.ts';

/** Whether the measured `src/` records previous-version links (#1334); a baseline from before them does not. */
function recordsLinks(): boolean {
  return Reflect.has(ConeWriteBasis.prototype, 'nodePropertyPrevious');
}

/** The node and edge registers that `ops` write. A wire `PropSet` names a node or, in its legacy form, an edge. */
function registerTargets(ops: readonly PatchOp[]): ConeWriteTargets {
  const written = ops.map((op) => normalizeRawOp(op));
  return new ConeWriteTargets({
    nodes: [],
    edges: written.flatMap((op) => (op instanceof EdgePropSet ? [{ from: op.from, to: op.to, label: op.label }] : [])),
    registerNodes: written.flatMap((op) => (op instanceof NodePropSet || op instanceof PropertyClear ? [op.node] : [])),
  });
}

function previousOf(op: PatchOp, basis: ConeWriteBasis): readonly EventId[] | undefined {
  const written = normalizeRawOp(op);
  if (written instanceof EdgePropSet) {
    return basis.edgePropertyPrevious({ from: written.from, to: written.to, label: written.label, key: written.key });
  }
  return written instanceof NodePropSet || written instanceof PropertyClear ? basis.nodePropertyPrevious(written.node, written.key) : undefined;
}

/** `op` in its own form, with the link that `basis` gives it when it sets or clears a property. */
function linkedOp(op: PatchOp, basis: ConeWriteBasis): PatchOp {
  const previous = previousOf(op, basis);
  if (op instanceof NodePropSet) {
    return new NodePropSet({ node: op.node, key: op.key, value: op.value, previous });
  }
  if (op instanceof PropSet) {
    return new PropSet({ node: op.node, key: op.key, value: op.value, previous });
  }
  if (op instanceof EdgePropSet) {
    return new EdgePropSet({ from: op.from, to: op.to, label: op.label, key: op.key, value: op.value, previous });
  }
  return op instanceof PropertyClear ? new PropertyClear({ node: op.node, key: op.key, previous }) : op;
}

/**
 * `entry` with the previous-version link on each property set and clear, of a
 * node or an edge, as a Warp write lowers it from the records that `reader`
 * holds before the write. The workloads mint bare operations, so without this
 * the ledger would not count the bytes of the links.
 */
export default async function withPreviousVersionLinks(entry: PatchEntry, reader: ConeReader): Promise<PatchEntry> {
  const targets = registerTargets(entry.patch.ops);
  if (targets.isEmpty() || !recordsLinks()) {
    return entry;
  }
  const basis = await ConeWriteBasis.capture({ reader, basis: ConeBasis.empty(), targets, policy: 'warn' });
  const ops = entry.patch.ops.map((op) => linkedOp(op, basis));
  const { schema, writer, lamport, context, reads, writes, entityAdmissions, observedFrontier } = entry.patch;
  return new PatchEntry({ sha: entry.sha, patch: new Patch({ schema, writer, lamport, context, ops, reads, writes, entityAdmissions, observedFrontier }) });
}
