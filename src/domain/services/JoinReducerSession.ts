import { Dot } from "../crdt/Dot.ts";
import { LWWRegister } from "../crdt/LWW.ts";
import VersionVector from "../crdt/VersionVector.ts";
import PatchError from "../errors/PatchError.ts";
import type StateSession from "../orset/session/StateSession.ts";
import { createTickReceipt, type OpOutcome, type TickReceipt } from "../types/TickReceipt.ts";
import BlobValue from "../types/ops/BlobValue.ts";
import EdgeAdd from "../types/ops/EdgeAdd.ts";
import EdgePropSet from "../types/ops/EdgePropSet.ts";
import EdgeRemove from "../types/ops/EdgeRemove.ts";
import NodeAdd from "../types/ops/NodeAdd.ts";
import NodePropSet from "../types/ops/NodePropSet.ts";
import NodeRemove from "../types/ops/NodeRemove.ts";
import Op from "../types/ops/Op.ts";
import type OpOutcomeResult from "../types/ops/OpOutcomeResult.ts";
import OpApplied from "../types/ops/OpApplied.ts";
import OpRedundant from "../types/ops/OpRedundant.ts";
import OpSuperseded from "../types/ops/OpSuperseded.ts";
import type PropSet from "../types/ops/PropSet.ts";
import PropertyClear from "../types/ops/PropertyClear.ts";
import ReferenceAttach from "../types/ops/ReferenceAttach.ts";
import {
  PatchDiff,
  createEmptyDiff,
  createPatchDiffAccumulator,
  mergeDiffs,
} from "../types/PatchDiff.ts";
import { compareEventIds, EventId } from "../utils/EventId.ts";
import { advanceLifecycleEvent } from "./state/ElementLifecycle.ts";
import { reportPreviousEvents } from "./ReceiptPreviousEvents.ts";
import { recordClearedNode, recordSessionLifecycleOp, watchNodeClear } from "./ReducerSessionLifecycle.ts";
import { accumulateDiff, snapshotForDiff, withSettledRemovals, type ReplayDiffSnapshot } from "./ReducerSessionDiff.ts";
import type { ReducerPropValue, ReducerSessionFrame } from "./ReducerSessionFrame.ts";
import ReferenceAttachSessionEffect from "./ReferenceAttachSessionEffect.ts";
import ReferenceAdmissionPolicy from "./ReferenceAdmissionPolicy.ts";
import {
  encodeEdgeKey,
  encodeEdgePropKey,
  encodePropKey,
  normalizeRawOp,
  type PatchLike, // nosemgrep: ts-no-like-types -- 0025C
} from "./JoinReducer.ts";

export { ReducerSessionFrame } from "./ReducerSessionFrame.ts";
export { joinFrames } from "./ReducerSessionJoin.ts";

type ReducerPropInput = PropSet["value"];

type ReplayMode = "fast" | "diff" | "receipt";

type SessionPatch = Readonly<{
  patch: PatchLike; // nosemgrep: ts-no-like-types -- 0025C
  sha: string;
}>;

type SessionPatchSource = Iterable<SessionPatch> | AsyncIterable<SessionPatch>;

/*
 * Every session entry admits the whole patch through the owned-reference
 * admission policy before it applies any op (#819, F-8); the production
 * policy applies when none is injected.
 */

export async function applyFastInSession(
  frame: ReducerSessionFrame,
  patch: PatchLike, // nosemgrep: ts-no-like-types -- 0025C
  patchSha: string,
  admission?: ReferenceAdmissionPolicy,
): Promise<void> {
  ReferenceAdmissionPolicy.orClosed(admission).requirePatch(patch, patchSha);
  await applyPatchInSession(frame, patch, patchSha, "fast");
}

export async function applyWithDiffInSession(
  frame: ReducerSessionFrame,
  patch: PatchLike, // nosemgrep: ts-no-like-types -- 0025C
  patchSha: string,
  admission?: ReferenceAdmissionPolicy,
): Promise<PatchDiff> {
  ReferenceAdmissionPolicy.orClosed(admission).requirePatch(patch, patchSha);
  const result = await applyPatchInSession(frame, patch, patchSha, "diff");
  return result.diff;
}

export async function applyWithReceiptInSession(
  frame: ReducerSessionFrame,
  patch: PatchLike, // nosemgrep: ts-no-like-types -- 0025C
  patchSha: string,
  admission?: ReferenceAdmissionPolicy,
): Promise<TickReceipt> {
  ReferenceAdmissionPolicy.orClosed(admission).requirePatch(patch, patchSha);
  const result = await applyPatchInSession(frame, patch, patchSha, "receipt");
  return result.receipt;
}

/**
 * Applies only the page-backed OR-Set portion of a patch.
 *
 * This is the bounded cold-read reducer: it deliberately does not allocate
 * property registers, edge-birth metadata, receipts, diffs, or a frontier
 * projection. An owned graph-reference attach adds membership dots, so its
 * reassertion is applied here too (#819), once admission admits the patch.
 * `sha` names the patch in an admission refusal; it is empty when the
 * caller does not know it.
 */
export async function applyLivenessInSession(
  session: StateSession,
  patch: PatchLike, // nosemgrep: ts-no-like-types -- 0025C
  options: { readonly sha?: string; readonly admission?: ReferenceAdmissionPolicy } = {},
): Promise<void> {
  ReferenceAdmissionPolicy.orClosed(options.admission).requirePatch(patch, options.sha ?? "");
  for (const rawOp of patch.ops) {
    const op = normalizeRawOp(rawOp);
    if (!(op instanceof Op)) {
      continue;
    }
    op.validate();
    if (op instanceof NodeAdd) {
      await session.addNode(op.node, op.dot);
    } else if (op instanceof NodeRemove) {
      await session.removeNode(op.node, new Set(op.observedDots));
    } else if (op instanceof EdgeAdd) {
      await session.addEdge(encodeEdgeKey(op.from, op.to, op.label), op.dot);
    } else if (op instanceof EdgeRemove) {
      await session.removeEdge(
        encodeEdgeKey(op.from, op.to, op.label),
        new Set(op.observedDots),
      );
    } else if (op instanceof ReferenceAttach) {
      await ReferenceAttachSessionEffect.applyLiveness(session, op);
    }
  }
}

/** The owned-reference admission policy a session reduction runs before each patch (#819, F-8). */
type SessionAdmission = { readonly admission?: ReferenceAdmissionPolicy };

export function reducePatchesInSession(
  patches: SessionPatchSource,
  frame: ReducerSessionFrame,
  options?: SessionAdmission,
): Promise<ReducerSessionFrame>;
export function reducePatchesInSession(
  patches: SessionPatchSource,
  frame: ReducerSessionFrame,
  options: { readonly receipts: true } & SessionAdmission,
): Promise<{ frame: ReducerSessionFrame; receipts: TickReceipt[] }>;
export function reducePatchesInSession(
  patches: SessionPatchSource,
  frame: ReducerSessionFrame,
  options: { readonly trackDiff: true } & SessionAdmission,
): Promise<{ frame: ReducerSessionFrame; diff: PatchDiff }>;
export async function reducePatchesInSession(
  patches: SessionPatchSource,
  frame: ReducerSessionFrame,
  options?: { readonly receipts?: boolean; readonly trackDiff?: boolean } & SessionAdmission,
): Promise<
  ReducerSessionFrame | { frame: ReducerSessionFrame; receipts: TickReceipt[] } | { frame: ReducerSessionFrame; diff: PatchDiff }
> {
  const admission = ReferenceAdmissionPolicy.orClosed(options?.admission);
  if (options?.receipts === true) {
    const receipts: TickReceipt[] = [];
    for await (const { patch, sha } of patches) {
      receipts.push(await applyWithReceiptInSession(frame, patch, sha, admission));
    }
    return { frame, receipts };
  }

  if (options?.trackDiff === true) {
    let merged = createEmptyDiff();
    for await (const { patch, sha } of patches) {
      merged = mergeDiffs(merged, await applyWithDiffInSession(frame, patch, sha, admission));
    }
    // A remove is by dot, so it can end an element that no op of the stream names (#1120).
    return { frame, diff: withSettledRemovals(merged, await frame.session.settle()) };
  }

  for await (const { patch, sha } of patches) {
    await applyFastInSession(frame, patch, sha, admission);
  }
  return frame;
}

async function applyPatchInSession(
  frame: ReducerSessionFrame,
  patch: PatchLike, // nosemgrep: ts-no-like-types -- 0025C
  patchSha: string,
  mode: ReplayMode,
): Promise<{ readonly diff: PatchDiff; readonly receipt: TickReceipt }> {
  const diff = createPatchDiffAccumulator();
  const nodesCleared: string[] = [];
  const receiptOps: OpOutcome[] = [];

  for (let i = 0; i < patch.ops.length; i += 1) {
    const rawOp = patch.ops[i];
    if (rawOp === undefined) {
      continue;
    }
    const canonOp = normalizeRawOp(rawOp);
    if (!(canonOp instanceof Op)) {
      continue;
    }
    canonOp.validate();
    const eventId = new EventId(patch.lamport, patch.writer, patchSha, i);
    if (mode === "receipt") {
      const outcome = await computeOutcome(frame, canonOp, eventId);
      receiptOps.push(reportPreviousEvents(toReceiptOutcome(canonOp.receiptName, outcome), canonOp, outcome));
    }
    const before = mode === "diff"
      ? await snapshotForDiff(frame, canonOp)
      : { kind: "none" } satisfies ReplayDiffSnapshot;
    const clearWatch = watchNodeClear(frame, canonOp);
    await mutateInSession(frame, canonOp, eventId);
    recordSessionLifecycleOp(frame, canonOp, eventId);
    if (mode === "diff") {
      await accumulateDiff(diff, frame, before);
      recordClearedNode(nodesCleared, frame, clearWatch);
    }
  }

  foldPatchIntoFrame(frame, patch);

  return {
    diff: new PatchDiff({ ...diff, nodesCleared }),
    receipt: createTickReceipt({
      patchSha,
      writer: patch.writer,
      lamport: patch.lamport,
      ops: receiptOps,
    }),
  };
}

async function computeOutcome(
  frame: ReducerSessionFrame,
  op: Op,
  eventId: EventId,
): Promise<OpOutcomeResult> {
  if (op instanceof NodeAdd) {
    const dots = await frame.session.nodeDots(op.node);
    return dots.has(Dot.encode(op.dot))
      ? new OpRedundant(op.node)
      : new OpApplied(op.node);
  }
  if (op instanceof NodeRemove) {
    const dots = await frame.session.nodeDots(op.node);
    return hasEffectiveRemoval(dots, op.observedDots)
      ? new OpApplied(op.node)
      : new OpRedundant(op.node);
  }
  if (op instanceof EdgeAdd) {
    const edgeKey = encodeEdgeKey(op.from, op.to, op.label);
    const dots = await frame.session.edgeDots(edgeKey);
    return dots.has(Dot.encode(op.dot))
      ? new OpRedundant(edgeKey)
      : new OpApplied(edgeKey);
  }
  if (op instanceof EdgeRemove) {
    const edgeKey = encodeEdgeKey(op.from, op.to, op.label);
    const dots = await frame.session.edgeDots(edgeKey);
    return hasEffectiveRemoval(dots, op.observedDots)
      ? new OpApplied(edgeKey)
      : new OpRedundant(edgeKey);
  }
  if (op instanceof NodePropSet) {
    return propertyOutcome(frame.prop, encodePropKey(op.node, op.key), eventId);
  }
  if (op instanceof PropertyClear) {
    return propertyOutcome(frame.prop, encodePropKey(op.node, op.key), eventId);
  }
  if (op instanceof EdgePropSet) {
    return propertyOutcome(
      frame.prop,
      encodeEdgePropKey(op.from, op.to, op.label, op.key),
      eventId,
    );
  }
  if (op instanceof BlobValue) {
    return new OpApplied(op.oid);
  }
  if (op instanceof ReferenceAttach) {
    return ReferenceAttachSessionEffect.outcome(frame, op, eventId);
  }
  throw new PatchError(`Unsupported canonical op for session replay: ${op.type}`);
}

async function mutateInSession(
  frame: ReducerSessionFrame,
  op: Op,
  eventId: EventId,
): Promise<void> {
  if (op instanceof NodeAdd) {
    await frame.floatingTombstones.addNode(frame.session, op.node, op.dot);
    return;
  }
  if (op instanceof NodeRemove) {
    await frame.session.removeNode(op.node, new Set(op.observedDots));
    return;
  }
  if (op instanceof EdgeAdd) {
    const edgeKey = encodeEdgeKey(op.from, op.to, op.label);
    await frame.floatingTombstones.addEdge(frame.session, edgeKey, op.dot);
    advanceLifecycleEvent(frame.edgeBirthEvent, edgeKey, eventId);
    return;
  }
  if (op instanceof EdgeRemove) {
    const edgeKey = encodeEdgeKey(op.from, op.to, op.label);
    await frame.session.removeEdge(edgeKey, new Set(op.observedDots));
    return;
  }
  if (op instanceof NodePropSet) {
    setProperty(frame.prop, encodePropKey(op.node, op.key), eventId, op);
    return;
  }
  if (op instanceof PropertyClear) {
    clearProperty(frame.prop, encodePropKey(op.node, op.key), eventId, op);
    return;
  }
  if (op instanceof EdgePropSet) {
    setProperty(
      frame.prop,
      encodeEdgePropKey(op.from, op.to, op.label, op.key),
      eventId,
      op,
    );
    return;
  }
  if (op instanceof BlobValue) {
    return;
  }
  if (op instanceof ReferenceAttach) {
    await ReferenceAttachSessionEffect.mutate(frame, op, eventId);
    return;
  }
  throw new PatchError(`Unsupported canonical op for session replay: ${op.type}`);
}

function foldPatchIntoFrame(frame: ReducerSessionFrame, patch: PatchLike): void { // nosemgrep: ts-no-like-types -- 0025C
  const {context} = patch;
  const contextVV = context instanceof VersionVector
    ? context.clone()
    : VersionVector.from(context instanceof Map ? context : context ?? {});
  const merged = frame.observedFrontier.merge(contextVV);
  for (const [writerId, counter] of merged) {
    frame.observedFrontier.set(writerId, counter);
  }
  const current = frame.observedFrontier.get(patch.writer) ?? 0;
  if (patch.lamport > current) {
    frame.observedFrontier.set(patch.writer, patch.lamport);
  }
}

function setProperty(
  prop: Map<string, LWWRegister<ReducerPropValue>>,
  storageKey: string,
  eventId: EventId,
  write: NodePropSet | EdgePropSet,
): void {
  const current = prop.get(storageKey);
  // The register keeps the previous-version link of the write (#1334), as the in-memory reducer does.
  const next = LWWRegister.max(current, LWWRegister.set(eventId, normalizePropValue(write.value), write.previous));
  prop.set(storageKey, next);
}

function clearProperty(
  prop: Map<string, LWWRegister<ReducerPropValue>>,
  storageKey: string,
  eventId: EventId,
  clear: PropertyClear,
): void {
  const current = prop.get(storageKey);
  const next = LWWRegister.max(current, LWWRegister.clear<ReducerPropValue>(eventId, clear.previous));
  prop.set(storageKey, next);
}

function propertyOutcome(
  prop: ReadonlyMap<string, LWWRegister<ReducerPropValue>>,
  storageKey: string,
  eventId: EventId,
): OpOutcomeResult {
  const current = prop.get(storageKey);
  if (current === undefined) {
    return new OpApplied(storageKey);
  }
  const comparison = compareEventIds(eventId, current.eventId);
  if (comparison > 0) {
    return new OpApplied(storageKey);
  }
  if (comparison < 0) {
    return new OpSuperseded(storageKey, current.eventId);
  }
  return new OpRedundant(storageKey);
}

function hasEffectiveRemoval(
  currentDots: ReadonlySet<string>,
  observedDots: readonly string[],
): boolean {
  for (const dot of observedDots) {
    if (currentDots.has(dot)) {
      return true;
    }
  }
  return false;
}

function toReceiptOutcome(receiptName: string, outcome: OpOutcomeResult): OpOutcome {
  const entry: OpOutcome = {
    op: receiptName,
    target: outcome.target,
    result: outcome.result,
  };
  if (outcome instanceof OpSuperseded) {
    entry.reason = outcome.reason;
  }
  return entry;
}

function normalizePropValue(value: ReducerPropInput): ReducerPropValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalizePropValue(entry));
  }
  if (value !== undefined && typeof value === "object") {
    const normalized: { [key: string]: ReducerPropValue } = {};
    for (const [key, entry] of Object.entries(value)) {
      normalized[key] = normalizePropValue(entry);
    }
    return normalized;
  }
  throw new PatchError("Reducer session prop value is not a valid PropValue");
}
