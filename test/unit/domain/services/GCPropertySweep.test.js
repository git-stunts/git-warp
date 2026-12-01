/**
 * executeGC retention witnesses at the state level (#1031, v16.0.2).
 *
 * v16.0.1 added a property sweep to executeGC: it deleted every property
 * register whose node or edge was dead, and the birth events of dead edges,
 * after retiring tombstoned membership dots. Each deletion can make a replica
 * that ran GC disagree with one that did not after a later join. v16.0.2
 * retains all of that evidence and reports zero reclamation.
 *
 * Each witness builds two identical replicas, runs GC on one of them, joins the
 * same later data into both, and requires the same visible answer. The
 * expectations are the unswept answers; they do not encode the defect.
 */

import { describe, it, expect } from 'vitest';
import { executeGC } from '../../../../src/domain/services/GCPolicy.js';
import {
  cloneStateV5,
  createEmptyStateV5,
  joinStates,
} from '../../../../src/domain/services/JoinReducer.js';
import { orsetAdd, orsetContains, orsetRemove } from '../../../../src/domain/crdt/ORSet.js';
import { createDot, encodeDot } from '../../../../src/domain/crdt/Dot.js';
import { createVersionVector } from '../../../../src/domain/crdt/VersionVector.js';
import { compareEventIds } from '../../../../src/domain/utils/EventId.js';
import {
  encodeEdgeKey,
  encodeEdgePropKey,
  encodePropKey,
} from '../../../../src/domain/services/KeyCodec.js';

/**
 * @param {string} writerId
 * @param {number} lamport
 * @returns {import('../../../../src/domain/utils/EventId.js').EventId}
 */
function eventAt(writerId, lamport) {
  return { lamport, writerId, patchSha: 'abcdef01', opIndex: 0 };
}

/**
 * A version vector covering every dot in the state, as runGC computes it.
 * @param {import('../../../../src/domain/services/JoinReducer.js').WarpStateV5} state
 * @returns {import('../../../../src/domain/crdt/VersionVector.js').VersionVector}
 */
function coveringVV(state) {
  const vv = createVersionVector();
  for (const set of [state.nodeAlive, state.edgeAlive]) {
    for (const dots of set.entries.values()) {
      for (const encoded of dots) {
        const [writerId, counter] = encoded.split(':');
        vv.set(writerId, Math.max(vv.get(writerId) ?? 0, Number(counter)));
      }
    }
  }
  return vv;
}

/**
 * Returns [unswept, swept]: two copies of `state`, the second after GC.
 * @param {import('../../../../src/domain/services/JoinReducer.js').WarpStateV5} state
 * @returns {[import('../../../../src/domain/services/JoinReducer.js').WarpStateV5, import('../../../../src/domain/services/JoinReducer.js').WarpStateV5]}
 */
function forkAndSweep(state) {
  const swept = cloneStateV5(state);
  executeGC(swept, coveringVV(swept));
  return [cloneStateV5(state), swept];
}

/**
 * Visible node properties: none for a dead node, every register otherwise.
 * @param {import('../../../../src/domain/services/JoinReducer.js').WarpStateV5} state
 * @param {string} nodeId
 * @returns {Record<string, unknown> | null}
 */
function visibleNodeProps(state, nodeId) {
  if (!orsetContains(state.nodeAlive, nodeId)) {
    return null;
  }
  /** @type {Record<string, unknown>} */
  const props = {};
  for (const key of ['color']) {
    const register = state.prop.get(encodePropKey(nodeId, key));
    if (register) {
      props[key] = register.value;
    }
  }
  return props;
}

/**
 * Visible edge properties for x→y [rel], with the birth-event filter that
 * the public read path applies, or null when the edge is hidden.
 * @param {import('../../../../src/domain/services/JoinReducer.js').WarpStateV5} state
 * @returns {Record<string, unknown> | null}
 */
function visibleEdgeProps(state) {
  const edgeKey = encodeEdgeKey('x', 'y', 'rel');
  if (!orsetContains(state.edgeAlive, edgeKey)
    || !orsetContains(state.nodeAlive, 'x')
    || !orsetContains(state.nodeAlive, 'y')) {
    return null;
  }
  const birth = state.edgeBirthEvent.get(edgeKey);
  /** @type {Record<string, unknown>} */
  const props = {};
  const register = state.prop.get(encodeEdgePropKey('x', 'y', 'rel', 'weight'));
  if (register && !(birth && compareEventIds(register.eventId, birth) < 0)) {
    props.weight = register.value;
  }
  return props;
}

/**
 * Adds an element under a dot, then removes exactly that dot.
 * @param {import('../../../../src/domain/crdt/ORSet.js').ORSet} set
 * @param {string} element
 * @param {import('../../../../src/domain/crdt/Dot.js').Dot} dot
 * @returns {void}
 */
function addThenRemove(set, element, dot) {
  orsetAdd(set, element, dot);
  orsetRemove(set, new Set([encodeDot(dot)]));
}

describe('executeGC retention witnesses (#1031)', () => {
  it('keeps a node property written after removal visible after re-add', () => {
    const base = createEmptyStateV5();
    addThenRemove(base.nodeAlive, 'n', createDot('A', 1));
    base.prop.set(encodePropKey('n', 'color'), { eventId: eventAt('A', 3), value: 'red' });

    const reAdd = createEmptyStateV5();
    orsetAdd(reAdd.nodeAlive, 'n', createDot('B', 1));

    const [unswept, swept] = forkAndSweep(base);
    expect(visibleNodeProps(joinStates(unswept, reAdd), 'n')).toEqual({ color: 'red' });
    expect(visibleNodeProps(joinStates(swept, reAdd), 'n')).toEqual({ color: 'red' });
  });

  it('keeps an edge birth event that hides a delayed older property', () => {
    const edgeKey = encodeEdgeKey('x', 'y', 'rel');
    const base = createEmptyStateV5();
    orsetAdd(base.nodeAlive, 'x', createDot('A', 1));
    orsetAdd(base.nodeAlive, 'y', createDot('A', 2));
    addThenRemove(base.edgeAlive, edgeKey, createDot('A', 3));
    base.edgeBirthEvent.set(edgeKey, eventAt('A', 5));

    // A concurrent, earlier incarnation with a property newer than its own
    // birth but older than the retained birth.
    const delayed = createEmptyStateV5();
    orsetAdd(delayed.edgeAlive, edgeKey, createDot('B', 1));
    delayed.edgeBirthEvent.set(edgeKey, eventAt('B', 1));
    delayed.prop.set(encodeEdgePropKey('x', 'y', 'rel', 'weight'), { eventId: eventAt('B', 2), value: 1 });

    const [unswept, swept] = forkAndSweep(base);
    expect(visibleEdgeProps(joinStates(unswept, delayed))).toEqual({});
    expect(visibleEdgeProps(joinStates(swept, delayed))).toEqual({});
  });

  it('keeps a removed node removed after joining a stale addition', () => {
    const base = createEmptyStateV5();
    addThenRemove(base.nodeAlive, 'n', createDot('A', 1));

    const stale = createEmptyStateV5();
    orsetAdd(stale.nodeAlive, 'n', createDot('A', 1));

    const [unswept, swept] = forkAndSweep(base);
    expect(orsetContains(joinStates(unswept, stale).nodeAlive, 'n')).toBe(false);
    expect(orsetContains(joinStates(swept, stale).nodeAlive, 'n')).toBe(false);
  });

  it('keeps a removed edge removed after joining a stale addition', () => {
    const edgeKey = encodeEdgeKey('x', 'y', 'rel');
    const base = createEmptyStateV5();
    orsetAdd(base.nodeAlive, 'x', createDot('A', 1));
    orsetAdd(base.nodeAlive, 'y', createDot('A', 2));
    addThenRemove(base.edgeAlive, edgeKey, createDot('A', 3));

    const stale = createEmptyStateV5();
    orsetAdd(stale.edgeAlive, edgeKey, createDot('A', 3));

    const [unswept, swept] = forkAndSweep(base);
    for (const replica of [joinStates(unswept, stale), joinStates(swept, stale)]) {
      expect(orsetContains(replica.nodeAlive, 'x')).toBe(true);
      expect(orsetContains(replica.nodeAlive, 'y')).toBe(true);
      expect(orsetContains(replica.edgeAlive, edgeKey)).toBe(false);
    }
  });

  it('control: keeps a genuinely unobserved concurrent addition', () => {
    const base = createEmptyStateV5();
    addThenRemove(base.nodeAlive, 'n', createDot('A', 1));

    const concurrent = createEmptyStateV5();
    orsetAdd(concurrent.nodeAlive, 'n', createDot('B', 1));

    const [unswept, swept] = forkAndSweep(base);
    expect(orsetContains(joinStates(unswept, concurrent).nodeAlive, 'n')).toBe(true);
    expect(orsetContains(joinStates(swept, concurrent).nodeAlive, 'n')).toBe(true);
  });
});

describe('executeGC containment contract (#1031)', () => {
  it('retains membership, property, and birth evidence and reports zero', () => {
    const edgeKey = encodeEdgeKey('x', 'y', 'rel');
    const state = createEmptyStateV5();
    addThenRemove(state.nodeAlive, 'n', createDot('A', 1));
    addThenRemove(state.edgeAlive, edgeKey, createDot('A', 2));
    state.prop.set(encodePropKey('n', 'color'), { eventId: eventAt('A', 3), value: 'red' });
    state.prop.set(encodeEdgePropKey('x', 'y', 'rel', 'weight'), { eventId: eventAt('A', 3), value: 1 });
    state.edgeBirthEvent.set(edgeKey, eventAt('A', 2));
    const before = cloneStateV5(state);

    const result = executeGC(state, coveringVV(state));

    expect(result).toEqual({
      nodesCompacted: 0,
      edgesCompacted: 0,
      tombstonesRemoved: 0,
      propertiesPruned: 0,
      durationMs: expect.any(Number),
    });
    expect(state).toEqual(before);
  });

  it('still rejects an applied version vector that is not a Map', () => {
    const notAMap = /** @type {import('../../../../src/domain/crdt/VersionVector.js').VersionVector} */ (/** @type {unknown} */ ({}));
    expect(() => executeGC(createEmptyStateV5(), notAMap)).toThrow(
      expect.objectContaining({ code: 'E_GC_INVALID_VV' }),
    );
  });
});
