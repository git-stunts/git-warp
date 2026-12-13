/**
 * Shared property mutation, snapshot, and diff helpers used by
 * NodePropSet, EdgePropSet, and PropSet op classes.
 *
 * @module domain/types/ops/propHelpers
 */

import type { EventId } from '../../utils/EventId.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';
import type { PropValue } from '../PropValue.ts';

/** LWW property mutation — sets or updates a prop register. */
export function mutateProp(
  state: WarpState,
  propKey: string,
  eventId: EventId,
  value: unknown, // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
): void {
  state.mutatePropLWW(propKey, eventId, value as PropValue);
}

/** Pre-op snapshot for a property register. */
export function snapshotProp(state: WarpState, propKey: string): SnapshotBeforeOp {
  const reg = state.getEncodedProp(propKey);
  return { prevPropValue: reg !== undefined && !reg.cleared ? reg.value : undefined, propKey };
}

/**
 * Pre-op snapshot for a node property register. A register the node
 * lifecycle rule hides or a cleared tombstone has no visible value, so a
 * later write of the same value still shows up as a change.
 */
export function snapshotNodeProp(state: WarpState, nodeId: string, propKey: string): SnapshotBeforeOp {
  const reg = state.getEncodedProp(propKey);
  const visible = reg !== undefined && !reg.cleared && !state.isStaleNodeRegister(nodeId, reg);
  return { prevPropValue: visible ? reg.value : undefined, propKey };
}

/** Post-op diff accumulation for a property register. */
export function accumulatePropDiff(
  diff: MutablePatchDiff,
  state: WarpState,
  nodeId: string,
  key: string,
  before: SnapshotBeforeOp,
): void {
  const reg = before.propKey !== undefined ? state.getEncodedProp(before.propKey) : undefined;
  const newVal = reg !== undefined && !reg.cleared ? reg.value : undefined;
  if (newVal !== before.prevPropValue) {
    diff.propsChanged.push({
      nodeId,
      key,
      value: newVal,
      prevValue: before.prevPropValue,
    });
  }
}
