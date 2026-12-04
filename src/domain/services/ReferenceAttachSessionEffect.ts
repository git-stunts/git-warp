/**
 * ReferenceAttachSessionEffect — session replay of one `ReferenceAttach`
 * (#819, #1283).
 *
 * It applies the same effect as `ReferenceAttachEffect`, with the page-backed
 * membership of a reducer session: an owned attach adds its reassertion dots
 * to the owner closure with no birth event and admits its ownership fact; a
 * live attach writes the slot's last-writer-wins value. The reference part
 * and the receipt outcome are shared with the in-memory reducer, so both
 * folds give the same `ReferenceState`.
 *
 * @module domain/services/ReferenceAttachSessionEffect
 */

import type StateSession from "../orset/session/StateSession.ts";
import OwnedReferenceAttachment from "../graph/reference/OwnedReferenceAttachment.ts";
import type { MutablePatchDiff } from "../types/PatchDiff.ts";
import type OpOutcomeResult from "../types/ops/OpOutcomeResult.ts";
import type ReferenceAttach from "../types/ops/ReferenceAttach.ts";
import type { EventId } from "../utils/EventId.ts";
import type { ReducerSessionFrame } from "./ReducerSessionFrame.ts";
import ReferenceAttachEffect from "./state/ReferenceAttachEffect.ts";

/** The membership of the owner closure before one attach, for the diff. */
export type ReferenceAttachSessionSnapshot = {
  readonly kind: "reference-attach";
  readonly nodes: readonly { readonly node: string; readonly aliveBefore: boolean }[];
  readonly edge: { readonly key: string; readonly from: string; readonly to: string; readonly label: string; readonly aliveBefore: boolean } | null;
};

export default class ReferenceAttachSessionEffect {
  static async mutate(frame: ReducerSessionFrame, op: ReferenceAttach, eventId: EventId): Promise<void> {
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      for (const [node, dot] of payload.nodes) {
        await frame.floatingTombstones.addNode(frame.session, node, dot);
      }
      if (payload.edge !== null) {
        await frame.floatingTombstones.addEdge(frame.session, payload.edge.key, payload.edge.dot);
      }
    }
    ReferenceAttachEffect.applyReferences(op, frame.references, eventId);
  }

  /** The liveness-only part: the reassertion dots of an owned attach; a live attach changes no membership. */
  static async applyLiveness(session: StateSession, op: ReferenceAttach): Promise<void> {
    const { payload } = op;
    if (!(payload instanceof OwnedReferenceAttachment)) {
      return;
    }
    for (const [node, dot] of payload.nodes) {
      await session.addNode(node, dot);
    }
    if (payload.edge !== null) {
      await session.addEdge(payload.edge.key, payload.edge.dot);
    }
  }

  static outcome(frame: ReducerSessionFrame, op: ReferenceAttach, eventId: EventId): OpOutcomeResult {
    return ReferenceAttachEffect.outcomeIn(op, frame.references, eventId);
  }

  static async snapshot(frame: ReducerSessionFrame, op: ReferenceAttach): Promise<ReferenceAttachSessionSnapshot> {
    const { payload } = op;
    if (!(payload instanceof OwnedReferenceAttachment)) {
      return { kind: "reference-attach", nodes: [], edge: null };
    }
    const nodes: { readonly node: string; readonly aliveBefore: boolean }[] = [];
    for (const [node] of payload.nodes) {
      nodes.push({ node, aliveBefore: await frame.session.nodeContains(node) });
    }
    if (payload.edge === null) {
      return { kind: "reference-attach", nodes, edge: null };
    }
    const { key, record } = payload.edge;
    const edge = { key, from: record.from.toString(), to: record.to.toString(), label: record.typeId.toString(), aliveBefore: await frame.session.edgeContains(key) };
    return { kind: "reference-attach", nodes, edge };
  }

  static async accumulate(diff: MutablePatchDiff, frame: ReducerSessionFrame, before: ReferenceAttachSessionSnapshot): Promise<void> {
    for (const { node, aliveBefore } of before.nodes) {
      if (!aliveBefore && await frame.session.nodeContains(node)) {
        diff.nodesAdded.push(node);
      }
    }
    await accumulateEdge(diff, frame, before.edge);
  }
}

async function accumulateEdge(diff: MutablePatchDiff, frame: ReducerSessionFrame, edge: ReferenceAttachSessionSnapshot['edge']): Promise<void> {
  if (edge === null || edge.aliveBefore) {
    return;
  }
  if (await frame.session.edgeContains(edge.key)) {
    diff.edgesAdded.push({ from: edge.from, to: edge.to, label: edge.label });
  }
}
