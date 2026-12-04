import type LiveGraphReference from '../../graph/reference/LiveGraphReference.ts';
import LiveSlotRegister from '../../graph/reference/LiveSlotRegister.ts';
import OwnedReferenceAttachment from '../../graph/reference/OwnedReferenceAttachment.ts';
import type ReferenceState from '../../graph/reference/ReferenceState.ts';
import type { MutablePatchDiff } from '../../types/PatchDiff.ts';
import OpApplied from '../../types/ops/OpApplied.ts';
import type OpOutcomeResult from '../../types/ops/OpOutcomeResult.ts';
import OpRedundant from '../../types/ops/OpRedundant.ts';
import OpSuperseded from '../../types/ops/OpSuperseded.ts';
import type ReferenceAttach from '../../types/ops/ReferenceAttach.ts';
import type { SnapshotBeforeOp } from '../../types/ops/SnapshotBeforeOp.ts';
import type { EventId } from '../../utils/EventId.ts';
import type WarpState from './WarpState.ts';

/**
 * The reducer effect of one `ReferenceAttach` (#819, #1200 ruling).
 *
 * An owned attach adds its own reassertion dots to the owner closure's
 * membership and admits its ownership fact. It records no birth event, so a
 * property that a concurrent removal cleared stays cleared, and an edge
 * keeps its property registers. Applying the same attach again adds the same
 * dots and the same fact, which changes nothing. Materialization never mints
 * a dot: every dot comes from the patch.
 *
 * A live attach writes the slot's live value under last-writer-wins.
 */
export default class ReferenceAttachEffect {
  static mutate(op: ReferenceAttach, state: WarpState, eventId: EventId): void {
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      for (const [node, dot] of payload.nodes) {
        state.nodeAlive.add(node, dot);
      }
      if (payload.edge !== null) {
        state.edgeAlive.add(payload.edge.key, payload.edge.dot);
      }
    }
    ReferenceAttachEffect.applyReferences(op, state.references, eventId);
  }

  /**
   * The reference part of the effect, shared by the in-memory reducer and
   * session replay: admit the ownership fact, or write the live value.
   * The caller adds the reassertion dots to its own membership store first.
   */
  static applyReferences(op: ReferenceAttach, references: ReferenceState, eventId: EventId): void {
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      references.admitOwned(payload.fact, [...op.observed, ...payload.encodedDots()]);
      return;
    }
    references.writeLive(liveRegister(op, payload, eventId));
  }

  static outcome(op: ReferenceAttach, state: WarpState, eventId: EventId): OpOutcomeResult {
    return ReferenceAttachEffect.outcomeIn(op, state.references, eventId);
  }

  /** The receipt outcome against `references`; it reads only and is shared with session replay. */
  static outcomeIn(op: ReferenceAttach, references: ReferenceState, eventId: EventId): OpOutcomeResult {
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      const target = payload.fact.attachment.toString();
      return references.hasFact(payload.fact.attachment) ? new OpRedundant(target) : new OpApplied(target);
    }
    const register = liveRegister(op, payload, eventId);
    const target = `${op.owner.join(' ')} ${op.slot}`;
    const winner = references.liveWinner(register);
    return winner === register ? new OpApplied(target) : new OpSuperseded(target, winner.eventId);
  }

  static snapshot(op: ReferenceAttach, state: WarpState): SnapshotBeforeOp {
    const { payload } = op;
    if (!(payload instanceof OwnedReferenceAttachment)) {
      return {};
    }
    const alive = new Set(payload.nodes.map(([node]) => node).filter((node) => state.nodeAlive.contains(node)));
    if (payload.edge === null) {
      return { aliveBeforeNodes: alive };
    }
    return { aliveBeforeNodes: alive, edgeKey: payload.edge.key, edgeWasAlive: state.edgeAlive.contains(payload.edge.key) };
  }

  static accumulate(op: ReferenceAttach, emission: DiffEmission): void {
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      accumulateNodes(payload, emission);
      accumulateEdge(payload, emission);
    }
  }
}

/** The diff an operation emits into, with the state after it and the snapshot before it. */
export type DiffEmission = {
  readonly diff: MutablePatchDiff;
  readonly state: WarpState;
  readonly before: SnapshotBeforeOp;
};

function accumulateNodes(payload: OwnedReferenceAttachment, { diff, state, before }: DiffEmission): void {
  for (const [node] of payload.nodes) {
    if (before.aliveBeforeNodes?.has(node) !== true && state.nodeAlive.contains(node)) {
      diff.nodesAdded.push(node);
    }
  }
}

function accumulateEdge(payload: OwnedReferenceAttachment, { diff, state, before }: DiffEmission): void {
  const { edge } = payload;
  if (edge === null || before.edgeWasAlive === true || !state.edgeAlive.contains(edge.key)) {
    return;
  }
  diff.edgesAdded.push({ from: edge.record.from.toString(), to: edge.record.to.toString(), label: edge.record.typeId.toString() });
}

function liveRegister(op: ReferenceAttach, reference: LiveGraphReference, eventId: EventId): LiveSlotRegister {
  return new LiveSlotRegister({ owner: op.parts.owner, slot: op.parts.slot, reference, eventId });
}
