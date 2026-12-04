/**
 * ReducerSessionJoin — the CRDT join of two reducer session frames.
 *
 * @module domain/services/ReducerSessionJoin
 */

import { Dot } from "../crdt/Dot.ts";
import { LWWRegister } from "../crdt/LWW.ts";
import type StateSession from "../orset/session/StateSession.ts";
import { ReducerSessionFrame, type ReducerPropValue } from "./ReducerSessionFrame.ts";
import { joinStateLifecycles } from "./state/StateLifecycle.ts";

/** Joins `right` into `left`'s session and returns the joined frame. */
export async function joinFrames(
  left: ReducerSessionFrame,
  right: ReducerSessionFrame,
): Promise<ReducerSessionFrame> {
  await mergeLiveNodesInto(left.session, right.session);
  await mergeLiveEdgesInto(left.session, right.session);
  const floatingTombstones = left.floatingTombstones.join(right.floatingTombstones);
  await floatingTombstones.tombstoneHeldDots(left.session);
  return new ReducerSessionFrame({
    session: left.session,
    prop: mergePropMaps(left.prop, right.prop),
    observedFrontier: left.observedFrontier.merge(right.observedFrontier),
    ...joinStateLifecycles(left, right),
    floatingTombstones,
    references: left.references.join(right.references),
  });
}

function mergePropMaps(
  left: ReadonlyMap<string, LWWRegister<ReducerPropValue>>,
  right: ReadonlyMap<string, LWWRegister<ReducerPropValue>>,
): Map<string, LWWRegister<ReducerPropValue>> {
  const merged = new Map(left);
  for (const [key, rightValue] of right) {
    const winner = LWWRegister.max(merged.get(key), rightValue);
    merged.set(key, winner);
  }
  return merged;
}

async function mergeLiveNodesInto(
  target: StateSession,
  source: StateSession,
): Promise<void> {
  for await (const nodeState of source.scanNodeElementStates()) {
    for (const encodedDot of nodeState.dots) {
      await target.addNode(nodeState.element, Dot.decode(encodedDot));
    }
    for (const encodedDot of nodeState.tombstonedDots) {
      await target.addNode(nodeState.element, Dot.decode(encodedDot));
    }
    if (nodeState.tombstonedDots.size > 0) {
      await target.removeNode(nodeState.element, nodeState.tombstonedDots);
    }
  }
}

async function mergeLiveEdgesInto(
  target: StateSession,
  source: StateSession,
): Promise<void> {
  for await (const edgeState of source.scanEdgeElementStates()) {
    for (const encodedDot of edgeState.dots) {
      await target.addEdge(edgeState.element, Dot.decode(encodedDot));
    }
    for (const encodedDot of edgeState.tombstonedDots) {
      await target.addEdge(edgeState.element, Dot.decode(encodedDot));
    }
    if (edgeState.tombstonedDots.size > 0) {
      await target.removeEdge(edgeState.element, edgeState.tombstonedDots);
    }
  }
}
