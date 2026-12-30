/**
 * ReducerSessionDiff — the before-op snapshot and the diff accumulation of
 * session replay in diff mode.
 *
 * @module domain/services/ReducerSessionDiff
 */

import type { LWWRegister } from "../crdt/LWW.ts";
import type { SettledRemovals } from "../orset/session/StateSession.ts";
import { EdgeDiffEntry, PatchDiff, type MutablePatchDiff } from "../types/PatchDiff.ts";
import EdgeAdd from "../types/ops/EdgeAdd.ts";
import EdgePropSet from "../types/ops/EdgePropSet.ts";
import EdgeRemove from "../types/ops/EdgeRemove.ts";
import NodeAdd from "../types/ops/NodeAdd.ts";
import NodePropSet from "../types/ops/NodePropSet.ts";
import NodeRemove from "../types/ops/NodeRemove.ts";
import PropertyClear from "../types/ops/PropertyClear.ts";
import type Op from "../types/ops/Op.ts";
import ReferenceAttach from "../types/ops/ReferenceAttach.ts";
import { decodeEdgeKey, encodeEdgeKey, encodeEdgePropKey, encodePropKey, isEdgePropKey } from "./KeyCodec.ts";
import type { ReducerPropValue, ReducerSessionFrame } from "./ReducerSessionFrame.ts";
import ReferenceAttachSessionEffect, { type ReferenceAttachSessionSnapshot } from "./ReferenceAttachSessionEffect.ts";
import { isStaleNodeRegisterIn, type NodeLifecycleSource } from "./state/NodeLifecycle.ts";

export type ReplayDiffSnapshot =
  | { readonly kind: "node-add"; readonly target: string; readonly aliveBefore: boolean }
  | { readonly kind: "node-remove"; readonly target: string; readonly aliveBefore: boolean }
  | { readonly kind: "edge-add"; readonly target: string; readonly edge: { readonly from: string; readonly to: string; readonly label: string }; readonly aliveBefore: boolean }
  | { readonly kind: "edge-remove"; readonly target: string; readonly edge: { readonly from: string; readonly to: string; readonly label: string }; readonly aliveBefore: boolean }
  | { readonly kind: "prop"; readonly nodeId: string; readonly key: string; readonly storageKey: string; readonly prevValue?: ReducerPropValue }
  | ReferenceAttachSessionSnapshot
  | { readonly kind: "none" };

export async function snapshotForDiff(
  frame: ReducerSessionFrame,
  op: Op,
): Promise<ReplayDiffSnapshot> {
  if (op instanceof NodeAdd) {
    return {
      kind: "node-add",
      target: op.node,
      aliveBefore: await frame.session.nodeContains(op.node),
    };
  }
  if (op instanceof NodeRemove) {
    return {
      kind: "node-remove",
      target: op.node,
      aliveBefore: await frame.session.nodeContains(op.node),
    };
  }
  if (op instanceof EdgeAdd) {
    const target = encodeEdgeKey(op.from, op.to, op.label);
    return {
      kind: "edge-add",
      target,
      edge: { from: op.from, to: op.to, label: op.label },
      aliveBefore: await frame.session.edgeContains(target),
    };
  }
  if (op instanceof EdgeRemove) {
    const target = encodeEdgeKey(op.from, op.to, op.label);
    return {
      kind: "edge-remove",
      target,
      edge: { from: op.from, to: op.to, label: op.label },
      aliveBefore: await frame.session.edgeContains(target),
    };
  }
  if (op instanceof NodePropSet || op instanceof PropertyClear) {
    return propertySnapshot(frame.prop, op.node, op.key, encodePropKey(op.node, op.key), frame);
  }
  if (op instanceof EdgePropSet) {
    return propertySnapshot(
      frame.prop,
      encodeEdgeKey(op.from, op.to, op.label),
      op.key,
      encodeEdgePropKey(op.from, op.to, op.label, op.key),
    );
  }
  if (op instanceof ReferenceAttach) {
    return await ReferenceAttachSessionEffect.snapshot(frame, op);
  }
  return { kind: "none" };
}

export async function accumulateDiff(
  diff: MutablePatchDiff,
  frame: ReducerSessionFrame,
  before: ReplayDiffSnapshot,
): Promise<void> {
  if (before.kind === "node-add") {
    if (!before.aliveBefore && await frame.session.nodeContains(before.target)) {
      diff.nodesAdded.push(before.target);
    }
    return;
  }
  if (before.kind === "node-remove") {
    if (before.aliveBefore && !(await frame.session.nodeContains(before.target))) {
      diff.nodesRemoved.push(before.target);
    }
    return;
  }
  if (before.kind === "edge-add") {
    if (!before.aliveBefore && await frame.session.edgeContains(before.target)) {
      diff.edgesAdded.push(before.edge);
    }
    return;
  }
  if (before.kind === "edge-remove") {
    if (before.aliveBefore && !(await frame.session.edgeContains(before.target))) {
      diff.edgesRemoved.push(before.edge);
    }
    return;
  }
  if (before.kind === "reference-attach") {
    await ReferenceAttachSessionEffect.accumulate(diff, frame, before);
    return;
  }
  if (before.kind === "prop") {
    const nextValue = propertySnapshot(
      frame.prop, before.nodeId, before.key, before.storageKey,
      isEdgePropKey(before.storageKey) ? undefined : frame,
    ).prevValue;
    if (nextValue !== before.prevValue) {
      diff.propsChanged.push({
        nodeId: before.nodeId,
        key: before.key,
        value: nextValue,
        prevValue: before.prevValue,
      });
    }
  }
}

/**
 * The diff of a whole replay with the elements that the settle ended (#1120).
 *
 * The per-op diff sees only the element that a remove names. It misses an
 * element that lost its dot to a remove of another element, and it can count
 * an earlier add of it. The settle knows that each of these elements is not
 * alive at the end, so the diff gives each one as removed, once, and not as
 * added. Such an element can also have been added inside the same replay; to
 * remove it from an index that does not hold it changes nothing.
 */
export function withSettledRemovals(diff: PatchDiff, settled: SettledRemovals): PatchDiff {
  const nodes = new Set(settled.nodes);
  const edges = new Set(settled.edges);
  if (nodes.size === 0 && edges.size === 0) {
    return diff;
  }
  const otherNode = (node: string): boolean => !nodes.has(node);
  const otherEdge = (edge: EdgeDiffEntry): boolean => !edges.has(encodeEdgeKey(edge.from, edge.to, edge.label));
  return new PatchDiff({
    nodesAdded: diff.nodesAdded.filter(otherNode),
    nodesRemoved: [...diff.nodesRemoved.filter(otherNode), ...nodes],
    edgesAdded: diff.edgesAdded.filter(otherEdge),
    edgesRemoved: [...diff.edgesRemoved.filter(otherEdge), ...[...edges].map((key) => new EdgeDiffEntry(decodeEdgeKey(key)))],
    propsChanged: diff.propsChanged,
    nodesCleared: diff.nodesCleared,
  });
}

/** Snapshots a register before a write; a node register `lifecycle` hides counts as absent. */
function propertySnapshot(
  prop: ReadonlyMap<string, LWWRegister<ReducerPropValue>>,
  nodeId: string,
  key: string,
  storageKey: string,
  lifecycle?: NodeLifecycleSource,
): Extract<ReplayDiffSnapshot, { readonly kind: "prop" }> {
  const reg = prop.get(storageKey);
  if (reg === undefined || reg.cleared || (lifecycle !== undefined && isStaleNodeRegisterIn(lifecycle, nodeId, reg.eventId))) {
    return {
      kind: "prop",
      nodeId,
      key,
      storageKey,
    };
  }
  return {
    kind: "prop",
    nodeId,
    key,
    storageKey,
    prevValue: reg.value,
  };
}
