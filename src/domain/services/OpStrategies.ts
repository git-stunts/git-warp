/**
 * OpStrategies — per-op-type strategy table. Production code reads only
 * `receiptName` (conflict analysis). The reducers call the `Op` class
 * methods; the `validate`/`mutate`/`outcome`/`snapshot`/`accumulate`
 * methods here run only in tests, and a debt card tracks removing them.
 *
 * Each concrete `OpStrategy` subclass carries five operations for a
 * single op type:
 *
 *   1. `validate(op)`    — boundary field-shape checks
 *   2. `mutate(state, op, eventId)` — CRDT mutation (in place)
 *   3. `outcome(state, op, eventId)` — pre-mutation receipt outcome
 *   4. `snapshot(state, op)` — pre-mutation alive/prop snapshot
 *   5. `accumulate(diff, state, op, before)` — post-mutation diff emission
 *
 * The ADR-1 canonical split gives us three property strategies
 * (`PropSetStrategy`, `NodePropSetStrategy`, `EdgePropSetStrategy`)
 * that share mutate / snapshot / accumulate helpers via protected
 * statics on the base class.
 *
 * `OP_STRATEGIES` is a frozen Map; JoinReducer re-exports it but does not
 * dispatch through it.
 *
 * @module domain/services/OpStrategies
 */

import type { Dot } from '../crdt/Dot.ts';
import type { EventId } from '../utils/EventId.ts';
import { advanceLifecycleEvent } from './state/ElementLifecycle.ts';
import ReferenceAttachStrategy from './ReferenceAttachStrategy.ts';
import { recordNodeAdd, recordNodeRemove } from './state/NodeLifecycle.ts';
import {
  encodeEdgeKey,
  encodePropKey,
  encodeEdgePropKey,
  EDGE_PROP_PREFIX,
} from './KeyCodec.ts';
import PatchError from '../errors/PatchError.ts';
import type WarpState from './state/WarpState.ts';
import type { MutablePatchDiff } from '../types/PatchDiff.ts';
import OpApplied from '../types/ops/OpApplied.ts';
import type OpOutcomeResult from '../types/ops/OpOutcomeResult.ts';
import OpValidator from './OpValidator.ts';
import DiffCalculator from './DiffCalculator.ts';
import type { OpLike } from './OpLike.ts'; // nosemgrep: ts-no-like-types -- 0025C
import OpStrategy from './OpStrategy.ts';
import { validateOpStrategyRegistry } from './OpStrategyRegistryValidation.ts';
import ReceiptBuilder from './ReceiptBuilder.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';

/**
 * Concrete strategies — one per canonical op type.
 *
 * `OpLike`, `SnapshotBeforeOp`, and the abstract `OpStrategy` base // nosemgrep: ts-no-like-types -- 0025C
 * live in their own files; this module keeps only the concrete
 * strategy set and the registry used for reducer dispatch.
 */

// ===================================================================
// Concrete strategies — one per canonical op type
// ===================================================================

/**
 * Reads `observedDots` as a set.
 *
 * `validate` guarantees the field is a re-iterable collection, so `snapshot`
 * and `mutate` can each read it and see the same dots.
 */
function observedDotSet(op: OpLike): Set<string> { // nosemgrep: ts-no-like-types -- 0025C
  const raw = op.observedDots as Iterable<string>;
  return new Set<string>(raw);
}

/**
 * Reads a required owner-identity field of a remove op. A remove must name
 * its owner (#193), so a missing field is a malformed op, not a wildcard.
 */
function requiredOwnerField(op: OpLike, field: 'node' | 'from' | 'to' | 'label'): string { // nosemgrep: ts-no-like-types -- 0025C
  const value = op[field];
  if (typeof value !== 'string') {
    throw new PatchError(
      `${op.type} op requires '${field}' to be a string, got ${typeof value}`,
      { context: { opType: op.type, field, actual: typeof value } },
    );
  }
  return value;
}

/** Encodes the owning edge key of an `EdgeRemove` op. */
function requiredEdgeKey(op: OpLike): string { // nosemgrep: ts-no-like-types -- 0025C
  return encodeEdgeKey(
    requiredOwnerField(op, 'from'),
    requiredOwnerField(op, 'to'),
    requiredOwnerField(op, 'label'),
  );
}

class NodeAddStrategy extends OpStrategy {
  readonly receiptName = 'NodeAdd';
  validate(op: OpLike): void { OpValidator.assertString(op, 'node'); OpValidator.assertDot(op); } // nosemgrep: ts-no-like-types -- 0025C
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    const { node } = op;
    if (typeof node !== 'string') { throw new PatchError('NodeAdd requires a string node'); }
    state.nodeAlive.add(node, op.dot as Dot);
    recordNodeAdd(state, node, eventId);
  }
  outcome(state: WarpState, op: OpLike): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.nodeAddOutcome(state.nodeAlive, { node: op.node as string, dot: op.dot as Dot });
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return { nodeWasAlive: state.nodeAlive.contains(op.node as string) };
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    if (before.nodeWasAlive !== true && state.nodeAlive.contains(op.node as string)) {
      diff.nodesAdded.push(op.node as string);
    }
  }
}

class NodeRemoveStrategy extends OpStrategy {
  readonly receiptName = 'NodeTombstone';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    requiredOwnerField(op, 'node');
    OpValidator.assertIterable(op, 'observedDots');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    const node = requiredOwnerField(op, 'node');
    const dots = observedDotSet(op);
    state.nodeAlive.remove(dots);
    if (dots.size > 0) {
      recordNodeRemove(state, node, eventId);
    }
  }
  outcome(state: WarpState, op: OpLike): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.nodeRemoveOutcome(state.nodeAlive, {
      node: requiredOwnerField(op, 'node'),
      observedDots: observedDotSet(op),
    });
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return { aliveBeforeNodes: DiffCalculator.aliveElementsForDots(state.nodeAlive, observedDotSet(op)) };
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, _op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    DiffCalculator.collectNodeRemovals(diff, state, before.aliveBeforeNodes);
  }
}

class EdgeAddStrategy extends OpStrategy {
  readonly receiptName = 'EdgeAdd';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    OpValidator.assertString(op, 'from');
    OpValidator.assertString(op, 'to');
    OpValidator.assertString(op, 'label');
    OpValidator.assertDot(op);
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    const edgeKey = encodeEdgeKey(op.from as string, op.to as string, op.label as string);
    state.edgeAlive.add(edgeKey, op.dot as Dot);
    advanceLifecycleEvent(state.edgeBirthEvent, edgeKey, eventId);
  }
  outcome(state: WarpState, op: OpLike): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    const edgeKey = encodeEdgeKey(op.from as string, op.to as string, op.label as string);
    return ReceiptBuilder.edgeAddOutcome(state.edgeAlive, { dot: op.dot as Dot }, edgeKey);
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    const ek = encodeEdgeKey(op.from as string, op.to as string, op.label as string);
    return { edgeWasAlive: state.edgeAlive.contains(ek), edgeKey: ek };
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    if (before.edgeWasAlive !== true && before.edgeKey !== undefined && state.edgeAlive.contains(before.edgeKey)) {
      diff.edgesAdded.push({ from: op.from as string, to: op.to as string, label: op.label as string });
    }
  }
}

class EdgeRemoveStrategy extends OpStrategy {
  readonly receiptName = 'EdgeTombstone';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    requiredEdgeKey(op);
    OpValidator.assertIterable(op, 'observedDots');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    const edgeKey = requiredEdgeKey(op);
    const dots = observedDotSet(op);
    state.edgeAlive.remove(dots);
    if (dots.size > 0) {
      advanceLifecycleEvent(state.edgeRemoveEvent, edgeKey, eventId);
    }
  }
  outcome(state: WarpState, op: OpLike): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.edgeRemoveOutcome(state.edgeAlive, {
      from: requiredOwnerField(op, 'from'),
      to: requiredOwnerField(op, 'to'),
      label: requiredOwnerField(op, 'label'),
      observedDots: observedDotSet(op),
    });
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return { aliveBeforeEdges: DiffCalculator.aliveElementsForDots(state.edgeAlive, observedDotSet(op)) };
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, _op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    DiffCalculator.collectEdgeRemovals(diff, state, before.aliveBeforeEdges);
  }
}

class NodePropSetStrategy extends OpStrategy {
  readonly receiptName = 'NodePropSet';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    OpValidator.assertString(op, 'node');
    OpValidator.assertString(op, 'key');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._mutateProp(state, {
      propKey: encodePropKey(op.node as string, op.key as string),
      eventId,
      value: op.value,
    });
  }
  outcome(state: WarpState, op: OpLike, eventId: EventId): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.propSetOutcome(state, { node: op.node as string, key: op.key as string }, eventId);
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return OpStrategy._snapshotProp(state, encodePropKey(op.node as string, op.key as string));
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._accumulatePropDiff(diff, state, {
      nodeId: op.node as string,
      key: op.key as string,
      before,
    });
  }
}

class EdgePropSetStrategy extends OpStrategy {
  readonly receiptName = 'EdgePropSet';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    OpValidator.assertString(op, 'from');
    OpValidator.assertString(op, 'to');
    OpValidator.assertString(op, 'label');
    OpValidator.assertString(op, 'key');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._mutateProp(
      state,
      {
        propKey: encodeEdgePropKey(op.from as string, op.to as string, op.label as string, op.key as string),
        eventId,
        value: op.value,
      },
    );
  }
  outcome(state: WarpState, op: OpLike, eventId: EventId): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.edgePropSetOutcome(
      state,
      { from: op.from as string, to: op.to as string, label: op.label as string, key: op.key as string },
      eventId,
    );
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return OpStrategy._snapshotProp(
      state,
      encodeEdgePropKey(op.from as string, op.to as string, op.label as string, op.key as string),
    );
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._accumulatePropDiff(
      diff,
      state,
      {
        nodeId: encodeEdgeKey(op.from as string, op.to as string, op.label as string),
        key: op.key as string,
        before,
      },
    );
  }
}

class PropSetStrategy extends OpStrategy {
  readonly receiptName = 'PropSet';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    OpValidator.assertString(op, 'node');
    OpValidator.assertString(op, 'key');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    // Legacy raw PropSet — must NOT carry edge-property encoding at this point.
    if (typeof op.node === 'string' && op.node[0] === EDGE_PROP_PREFIX) {
      throw new PatchError(
        'Unnormalized legacy edge-property PropSet reached canonical apply path. ' +
        'Call normalizeRawOp() at the decode boundary.',
        { context: { opType: 'PropSet', node: op.node } },
      );
    }
    OpStrategy._mutateProp(state, {
      propKey: encodePropKey(op.node as string, op.key as string),
      eventId,
      value: op.value,
    });
  }
  outcome(state: WarpState, op: OpLike, eventId: EventId): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.propSetOutcome(state, { node: op.node as string, key: op.key as string }, eventId);
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return OpStrategy._snapshotProp(state, encodePropKey(op.node as string, op.key as string));
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._accumulatePropDiff(diff, state, {
      nodeId: op.node as string,
      key: op.key as string,
      before,
    });
  }
}

class PropertyClearStrategy extends OpStrategy {
  readonly receiptName = 'PropertyClear';
  validate(op: OpLike): void { // nosemgrep: ts-no-like-types -- 0025C
    OpValidator.assertString(op, 'node');
    OpValidator.assertString(op, 'key');
  }
  mutate(state: WarpState, op: OpLike, eventId: EventId): void { // nosemgrep: ts-no-like-types -- 0025C
    state.clearPropLWW(encodePropKey(op.node as string, op.key as string), eventId);
  }
  outcome(state: WarpState, op: OpLike, eventId: EventId): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    return ReceiptBuilder.propSetOutcome(state, { node: op.node as string, key: op.key as string }, eventId);
  }
  snapshot(state: WarpState, op: OpLike): SnapshotBeforeOp { // nosemgrep: ts-no-like-types -- 0025C
    return OpStrategy._snapshotProp(state, encodePropKey(op.node as string, op.key as string));
  }
  accumulate(diff: MutablePatchDiff, state: WarpState, op: OpLike, before: SnapshotBeforeOp): void { // nosemgrep: ts-no-like-types -- 0025C
    OpStrategy._accumulatePropDiff(diff, state, {
      nodeId: op.node as string,
      key: op.key as string,
      before,
    });
  }
}

class BlobValueStrategy extends OpStrategy {
  readonly receiptName = 'BlobValue';
  validate(_op: OpLike): void { /* forward-compat: no structural check */ } // nosemgrep: ts-no-like-types -- 0025C
  mutate(_state: WarpState, _op: OpLike): void { /* BlobValue has no state effect */ } // nosemgrep: ts-no-like-types -- 0025C
  outcome(_state: WarpState, op: OpLike): OpOutcomeResult { // nosemgrep: ts-no-like-types -- 0025C
    const blobOid = op.oid;
    const blobTarget = (typeof blobOid === 'string' && blobOid.length > 0) ? blobOid : '*';
    return new OpApplied(blobTarget);
  }
  snapshot(_state: WarpState, _op: OpLike): SnapshotBeforeOp { return {}; } // nosemgrep: ts-no-like-types -- 0025C
  accumulate(_diff: MutablePatchDiff, _state: WarpState, _op: OpLike, _before: SnapshotBeforeOp): void { /* no-op */ } // nosemgrep: ts-no-like-types -- 0025C
}

/**
 * Frozen registry mapping canonical op types to their strategy instances.
 * Adding a new op type means creating a new `OpStrategy` subclass and
 * registering it here.
 */
/**
 * Seals the dispatch registry against runtime mutation.
 *
 * `Object.freeze` alone is not enough: a Map keeps its entries in internal
 * slots, so `set`, `delete` and `clear` keep working on a frozen Map. Without
 * this, any caller could delete `NodeAdd` out of the reducer's dispatch table.
 * The Map identity is preserved so `instanceof Map` still holds for consumers.
 */
function sealRegistry(registry: Map<string, OpStrategy>): ReadonlyMap<string, OpStrategy> {
  const refuse = (operation: string) => (): never => {
    throw new PatchError(`OP_STRATEGIES is immutable; ${operation} is not permitted`);
  };
  Object.defineProperties(registry, {
    set: { value: refuse('set') },
    delete: { value: refuse('delete') },
    clear: { value: refuse('clear') },
  });
  return Object.freeze(registry);
}

export const OP_STRATEGIES: ReadonlyMap<string, OpStrategy> = sealRegistry(new Map<string, OpStrategy>([
  ['NodeAdd', new NodeAddStrategy()],
  ['NodeRemove', new NodeRemoveStrategy()],
  ['EdgeAdd', new EdgeAddStrategy()],
  ['EdgeRemove', new EdgeRemoveStrategy()],
  ['NodePropSet', new NodePropSetStrategy()],
  ['EdgePropSet', new EdgePropSetStrategy()],
  ['PropSet', new PropSetStrategy()],
  ['PropertyClear', new PropertyClearStrategy()],
  ['BlobValue', new BlobValueStrategy()],
  ['ReferenceAttach', new ReferenceAttachStrategy()],
]));

validateOpStrategyRegistry(OP_STRATEGIES);
