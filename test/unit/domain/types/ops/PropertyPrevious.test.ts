/**
 * #1334: each property write records the events of the versions it replaces.
 * `previous` absent means the link is missing (an old patch); an empty array
 * means a first write with no previous event.
 */
import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { LWWRegister } from '../../../../../src/domain/crdt/LWW.ts';
import VersionVector from '../../../../../src/domain/crdt/VersionVector.ts';
import PatchError from '../../../../../src/domain/errors/PatchError.ts';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import { applyWithReceipt } from '../../../../../src/domain/services/JoinReducer.ts';
import { createImmutableWarpStateSnapshot } from '../../../../../src/domain/services/ImmutableSnapshot.ts';
import { createStateReaderProjectionState } from '../../../../../src/domain/services/state/StateReaderContext.ts';
import { ReducerSessionFrame, reducePatchesInSession } from '../../../../../src/domain/services/JoinReducerSession.ts';
import { lowerCanonicalOp, normalizeRawOp } from '../../../../../src/domain/services/OpNormalizer.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import PropSet from '../../../../../src/domain/types/ops/PropSet.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import { TickReceipt } from '../../../../../src/domain/types/TickReceipt.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../../../../src/domain/utils/previousEvents.ts';
import { WARP_WRITER_LIMIT } from '../../../../../src/application/WarpWriteComposition.ts';
import { encodeEdgePropKey, encodePropKey } from '../../../../../src/domain/services/KeyCodec.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const E0 = new EventId(1, 'alice', SHA_A, 1);
const E1 = new EventId(2, 'alice', SHA_B, 0);
const E2 = new EventId(2, 'bob', SHA_C, 0);
const EDGE = { from: 'a', to: 'b', label: 'l' };

/** A node property write that names the versions it replaces. */
function linked(key: string, value: number, previous: readonly EventId[]): NodePropSet {
  return new NodePropSet({ node: 'n', key, value, previous });
}

function patchOf(lamport: number, ops: NodePropSet[], extra: NodeAdd[] = []) {
  return { schema: 2 as const, writer: 'alice', lamport, context: VersionVector.empty(), ops: [...extra, ...ops] };
}

describe('property op previous events', () => {
  it('keeps no previous field on an op written without one (missing)', () => {
    expect('previous' in new NodePropSet('n', 'k', 1)).toBe(false);
    expect('previous' in new PropSet('n', 'k', 1)).toBe(false);
    expect('previous' in new EdgePropSet({ ...EDGE, key: 'k', value: 1 })).toBe(false);
    expect('previous' in new NodePropSet({ node: 'n', key: 'k', value: 1 })).toBe(false);
    expect('previous' in new PropSet({ node: 'n', key: 'k', value: 1, previous: undefined })).toBe(false);
    expect('previous' in new PropertyClear('n', 'k')).toBe(false);
    expect('previous' in new PropertyClear({ node: 'n', key: 'k', previous: undefined })).toBe(false);
  });

  it('keeps an empty array for a first write, distinct from missing', () => {
    const op = linked('k', 1, []);
    expect(op).toMatchObject({ node: 'n', key: 'k', value: 1, previous: [] });
    expect(Object.isFrozen(op.previous)).toBe(true);
    expect(Object.isFrozen(op)).toBe(true);
    const clear = new PropertyClear({ node: 'n', key: 'k', previous: [] });
    expect(clear).toMatchObject({ node: 'n', key: 'k', previous: [] });
    expect(Object.isFrozen(clear)).toBe(true);
  });

  it('orders and deduplicates the events so one write has one encoding', () => {
    expect(linked('k', 1, [E2, E0, E2, E1]).previous).toEqual([E0, E1, E2]);
    expect(new EdgePropSet({ ...EDGE, key: 'k', value: 1, previous: [E1, E0] }).previous).toEqual([E0, E1]);
    expect(new PropSet({ node: 'n', key: 'k', value: 1, previous: [E1, E0] }).previous).toEqual([E0, E1]);
    expect(new PropertyClear({ node: 'n', key: 'k', previous: [E1, E0, E1] }).previous).toEqual([E0, E1]);
  });

  it('names as many events as a graph has writer chains, and refuses one more', () => {
    const events = Array.from({ length: PREVIOUS_EVENTS_LIMIT }, (_, index) => new EventId(1, 'w', SHA_A, index));
    expect(PREVIOUS_EVENTS_LIMIT).toBe(WARP_WRITER_LIMIT);
    expect(linked('k', 1, events).previous).toHaveLength(PREVIOUS_EVENTS_LIMIT);
    expect(() => linked('k', 1, [...events, E0])).toThrow(PatchError);
    expect(() => LWWRegister.set(E1, 1, [...events, E0])).toThrow(PatchError);
    expect(() => new PropertyClear({ node: 'n', key: 'k', previous: [...events, E0] })).toThrow(PatchError);
    expect(() => LWWRegister.clear(E1, [...events, E0])).toThrow(PatchError);
  });

  it('refuses a previous list that holds anything but events', () => {
    // @ts-expect-error -- a plain object is not an EventId
    expect(() => new NodePropSet({ node: 'n', key: 'k', value: 1, previous: [{ lamport: 1 }] })).toThrow(PatchError);
    // @ts-expect-error -- a plain object is not an EventId
    expect(() => new PropSet({ node: 'n', key: 'k', value: 1, previous: [{ lamport: 1 }] })).toThrow(PatchError);
    // @ts-expect-error -- a plain object is not an EventId
    expect(() => new EdgePropSet({ ...EDGE, key: 'k', value: 1, previous: [{ lamport: 1 }] })).toThrow(PatchError);
    // @ts-expect-error -- a string is not an array of events
    expect(() => new NodePropSet({ node: 'n', key: 'k', value: 1, previous: 'e0' })).toThrow(PatchError);
  });

  it('validates the fields of a write given as one object like the positional form', () => {
    expect(() => new NodePropSet({ node: '', key: 'k', value: 1, previous: [] })).toThrow(PatchError);
    expect(() => new PropSet({ node: 'n', key: '', value: 1, previous: [] })).toThrow(PatchError);
    expect(() => new PropertyClear({ node: '', key: 'k', previous: [] })).toThrow(PatchError);
    expect(() => new PropertyClear({ node: 'n', key: '', previous: [] })).toThrow(PatchError);
  });

  it('carries the link across lowering to the wire PropSet and back to canonical', () => {
    const node = lowerCanonicalOp(linked('k', 1, [E0]));
    expect(node).toBeInstanceOf(PropSet);
    expect(normalizeRawOp(node)).toMatchObject({ type: 'NodePropSet', previous: [E0] });
    const edge = lowerCanonicalOp(new EdgePropSet({ ...EDGE, key: 'k', value: 1, previous: [] }));
    expect(normalizeRawOp(edge)).toMatchObject({ type: 'EdgePropSet', previous: [] });
  });

  it('keeps a missing link missing across lowering', () => {
    const lowered = lowerCanonicalOp(new NodePropSet('n', 'k', 1));
    expect('previous' in lowered).toBe(false);
    expect('previous' in normalizeRawOp(lowered)).toBe(false);
    const edge = lowerCanonicalOp(new EdgePropSet({ ...EDGE, key: 'k', value: 1 }));
    expect('previous' in edge).toBe(false);
    expect('previous' in normalizeRawOp(edge)).toBe(false);
  });

  it('hydrates the link of a decoded op record of each property type', () => {
    expect(normalizeRawOp({ type: 'PropSet', node: 'n', key: 'k', value: 1, previous: [E0] })).toMatchObject({ type: 'NodePropSet', previous: [E0] });
    expect(normalizeRawOp({ type: 'NodePropSet', node: 'n', key: 'k', value: 1, previous: [] })).toMatchObject({ type: 'NodePropSet', previous: [] });
    expect(normalizeRawOp({ type: 'EdgePropSet', ...EDGE, key: 'k', value: 1, previous: [E1] })).toMatchObject({ type: 'EdgePropSet', previous: [E1] });
    expect('previous' in normalizeRawOp({ type: 'NodePropSet', node: 'n', key: 'k', value: 1 })).toBe(false);
    expect(normalizeRawOp({ type: 'PropertyClear', node: 'n', key: 'k', previous: [E0] })).toMatchObject({ type: 'PropertyClear', previous: [E0] });
    expect('previous' in normalizeRawOp({ type: 'PropertyClear', node: 'n', key: 'k' })).toBe(false);
  });
});

describe('property register previous events', () => {
  it('keeps the link a set or cleared register is given, in event order, and none when it is given none', () => {
    expect(LWWRegister.set(E1, 1, [E2, E0, E0]).previous).toEqual([E0, E2]);
    expect(Object.isFrozen(LWWRegister.set(E1, 1, []).previous)).toBe(true);
    expect(LWWRegister.set(E1, 1).previous).toBeUndefined();
    expect(LWWRegister.clear(E1).previous).toBeUndefined();
    expect(LWWRegister.clear(E1, [E2, E0, E0])).toMatchObject({ cleared: true, value: null, previous: [E0, E2] });
    // @ts-expect-error -- a plain object is not an EventId
    expect(() => LWWRegister.set(E1, 1, [{ lamport: 1 }])).toThrow(PatchError);
  });

  it('joins two forms of one event in either order: a link wins over none, and the greater link over the other', () => {
    const links = [undefined, [], [E0], [E0, E1], [E0, E2], [E1]];
    for (const forms of [links.map((previous) => LWWRegister.set<number | null>(E2, 1, previous)), links.map((previous) => LWWRegister.clear<number>(E2, previous))]) {
      forms.forEach((low, index) => {
        for (const high of forms.slice(index)) {
          expect(LWWRegister.max(low, high)).toBe(high);
          expect(LWWRegister.max(high, low).previous).toEqual(high.previous);
        }
      });
    }
  });

  it('keeps the link, the event and the cleared mark when its value is replaced', () => {
    const copied = LWWRegister.set(E1, 1, [E0]).withValue('one');
    expect(copied).toMatchObject({ eventId: E1, value: 'one', cleared: false });
    expect(copied.previous).toEqual([E0]);
    expect(LWWRegister.set(E1, 1).withValue(2).previous).toBeUndefined();
    expect(LWWRegister.clear(E1, [E0]).withValue(null)).toMatchObject({ cleared: true, value: null, previous: [E0] });
  });

  it('keeps the link in an immutable snapshot of the state and in a projection of that snapshot', () => {
    const state = WarpState.empty();
    applyWithReceipt(state, patchOf(1, [linked('k', 0, [E0])]), SHA_B);
    const snapshot = createImmutableWarpStateSnapshot(state);
    const key = encodePropKey('n', 'k');
    expect(new Map(snapshot.prop).get(key)?.previous).toEqual([E0]);
    expect(createStateReaderProjectionState(snapshot).getEncodedProp(key)?.previous).toEqual([E0]);
  });

  it('keeps the link of a clear in the state, in its snapshot and in the receipt, and a later set keeps its own', () => {
    const state = WarpState.empty();
    const clear = new PropertyClear({ node: 'n', key: 'k', previous: [E0] });
    const { receipt } = applyWithReceipt(state, { ...patchOf(2, []), ops: [clear, new PropertyClear('n', 'old')] }, SHA_B);
    const key = encodePropKey('n', 'k');
    expect(receipt.ops[0]).toMatchObject({ op: 'PropertyClear', result: 'applied', previous: [E0] });
    expect(receipt.ops[1]).toMatchObject({ op: 'PropertyClear', result: 'applied' });
    expect(receipt.ops[1]).not.toHaveProperty('previous');
    expect(state.getEncodedProp(key)).toMatchObject({ cleared: true, previous: [E0] });
    expect(new Map(createImmutableWarpStateSnapshot(state).prop).get(key)).toMatchObject({ cleared: true, previous: [E0] });
    applyWithReceipt(state, patchOf(3, [linked('k', 1, [E1])]), SHA_C);
    expect(state.getEncodedProp(key)).toMatchObject({ value: 1, previous: [E1] });
  });

  it('names the version before it, and the winner carries its own link', () => {
    const state = WarpState.empty();
    applyWithReceipt(state, patchOf(1, [linked('k', 0, [])], [new NodeAdd('n', new Dot('alice', 1))]), SHA_A);
    applyWithReceipt(state, patchOf(2, [linked('k', 1, [new EventId(1, 'alice', SHA_A, 1)])]), SHA_B);
    const register = state.getEncodedProp(encodePropKey('n', 'k'));
    expect(register?.value).toBe(1);
    expect(register?.previous).toEqual([new EventId(1, 'alice', SHA_A, 1)]);
  });

  it('keeps the link of the winner when a write that loses arrives later', () => {
    const state = WarpState.empty();
    applyWithReceipt(state, patchOf(2, [linked('k', 1, [E0])]), SHA_B);
    applyWithReceipt(state, patchOf(1, [linked('k', 0, [])]), SHA_A);
    expect(state.getEncodedProp(encodePropKey('n', 'k'))?.previous).toEqual([E0]);
  });

  it('reports a register written without a link as missing, not as a first write', () => {
    const state = WarpState.empty();
    applyWithReceipt(state, patchOf(1, [new NodePropSet('n', 'k', 0)], [new NodeAdd('n', new Dot('alice', 1))]), SHA_A);
    expect(state.getEncodedProp(encodePropKey('n', 'k'))?.previous).toBeUndefined();
    applyWithReceipt(state, patchOf(2, [linked('k', 1, [])]), SHA_B);
    expect(state.getEncodedProp(encodePropKey('n', 'k'))?.previous).toEqual([]);
  });

  it('keeps the link of the register on an edge property and on a legacy wire PropSet', () => {
    const state = WarpState.empty();
    const edgeSet = new EdgePropSet({ ...EDGE, key: 'w', value: 1, previous: [E0] });
    applyWithReceipt(state, { writer: 'alice', lamport: 3, context: VersionVector.empty(), ops: [edgeSet] }, SHA_B);
    expect(state.getEncodedProp(encodeEdgePropKey('a', 'b', 'l', 'w'))?.previous).toEqual([E0]);
    new PropSet({ node: 'n', key: 'raw', value: 1, previous: [E1] }).mutate(state, E2);
    expect(state.getEncodedProp(encodePropKey('n', 'raw'))?.previous).toEqual([E1]);
  });
});

describe('tick receipt previous events', () => {
  it('reports the link of each applied property operation, with missing distinct from empty', () => {
    const state = WarpState.empty();
    const { receipt } = applyWithReceipt(state, patchOf(1, [
      linked('a', 0, []),
      linked('b', 0, [E0, E1]),
      new NodePropSet('n', 'c', 0),
    ], [new NodeAdd('n', new Dot('alice', 1))]), SHA_A);
    const [add, first, both, missing] = receipt.ops;
    expect(add).not.toHaveProperty('previous');
    expect(first).toMatchObject({ op: 'NodePropSet', result: 'applied', previous: [] });
    expect(both).toMatchObject({ previous: [E0, E1] });
    expect(Object.isFrozen(both?.previous)).toBe(true);
    expect(missing).not.toHaveProperty('previous');
  });

  it('reports the link of an applied edge property operation', () => {
    const edgeSet = new EdgePropSet({ ...EDGE, key: 'w', value: 1, previous: [E0] });
    const patch = { schema: 3 as const, writer: 'alice', lamport: 3, context: VersionVector.empty(), ops: [edgeSet] };
    const { receipt } = applyWithReceipt(WarpState.empty(), patch, SHA_B);
    expect(receipt.ops[0]).toMatchObject({ op: 'EdgePropSet', result: 'applied', previous: [E0] });
  });

  it('reports no link for a property operation that was not applied', () => {
    const state = WarpState.empty();
    applyWithReceipt(state, patchOf(2, [linked('k', 1, [E0])]), SHA_B);
    const { receipt } = applyWithReceipt(state, patchOf(1, [linked('k', 0, [])]), SHA_A);
    expect(receipt.ops[0]).toMatchObject({ result: 'superseded' });
    expect(receipt.ops[0]).not.toHaveProperty('previous');
  });

  it('refuses a receipt entry whose link is not an array of events', () => {
    const entry = { op: 'NodePropSet', target: 'n', result: 'applied' as const };
    // @ts-expect-error -- a plain object is not an EventId
    expect(() => new TickReceipt({ patchSha: SHA_A, writer: 'alice', lamport: 1, ops: [{ ...entry, previous: [{ lamport: 1 }] }] })).toThrow(WarpError);
    // @ts-expect-error -- a string is not an array of events
    expect(() => new TickReceipt({ patchSha: SHA_A, writer: 'alice', lamport: 1, ops: [{ ...entry, previous: 'e0' }] })).toThrow(WarpError);
    const receipt = new TickReceipt({ patchSha: SHA_A, writer: 'alice', lamport: 1, ops: [{ ...entry, previous: [E0] }] });
    expect(receipt.ops[0]?.previous).toEqual([E0]);
  });
});

describe('session reducer previous events', () => {
  it('reports the links the in-memory reducer reports, and keeps them on the frame registers', async () => {
    const session = await StateSession.open({
      nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(), codec: cborCodec,
      geometry: TrieGeometry.default16way(),
    });
    const frame = new ReducerSessionFrame({ session, prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map() });
    const ops = [
      new NodeAdd('n', new Dot('alice', 1)),
      linked('a', 0, []),
      linked('b', 0, [E1, E0]),
      new NodePropSet('n', 'c', 0),
      new EdgePropSet({ ...EDGE, key: 'w', value: 1, previous: [E0] }),
      new PropertyClear({ node: 'n', key: 'd', previous: [E1, E0] }),
    ];
    const patch = new Patch({ writer: 'alice', lamport: 1, context: {}, ops });
    const { receipts } = await reducePatchesInSession([{ patch, sha: SHA_A }], frame, { receipts: true });
    const memory = applyWithReceipt(WarpState.empty(), patch, SHA_A).receipt;
    expect(receipts[0]?.ops).toEqual(memory.ops);
    const [add, first, both, missing, edge, clear] = receipts[0]?.ops ?? [];
    expect(clear).toMatchObject({ op: 'PropertyClear', result: 'applied', previous: [E0, E1] });
    expect(frame.prop.get(encodePropKey('n', 'd'))).toMatchObject({ cleared: true, previous: [E0, E1] });
    expect(add).not.toHaveProperty('previous');
    expect(first).toMatchObject({ op: 'NodePropSet', result: 'applied', previous: [] });
    expect(both).toMatchObject({ previous: [E0, E1] });
    expect(missing).not.toHaveProperty('previous');
    expect(edge).toMatchObject({ op: 'EdgePropSet', result: 'applied', previous: [E0] });
    expect(frame.prop.get(encodePropKey('n', 'a'))?.previous).toEqual([]);
    expect(frame.prop.get(encodePropKey('n', 'b'))?.previous).toEqual([E0, E1]);
    expect(frame.prop.get(encodePropKey('n', 'c'))?.previous).toBeUndefined();
    expect(frame.prop.get(encodeEdgePropKey('a', 'b', 'l', 'w'))?.previous).toEqual([E0]);
  });

  it('reports no link for a property operation that the session did not apply', async () => {
    const session = await StateSession.open({
      nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(), codec: cborCodec,
      geometry: TrieGeometry.default16way(),
    });
    const frame = new ReducerSessionFrame({ session, prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map() });
    const winner = { patch: new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [linked('k', 1, [E0])] }), sha: SHA_B };
    const loser = { patch: new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [linked('k', 0, [])] }), sha: SHA_A };
    const { receipts } = await reducePatchesInSession([winner, loser], frame, { receipts: true });
    expect(receipts[1]?.ops[0]).toMatchObject({ result: 'superseded' });
    expect(receipts[1]?.ops[0]).not.toHaveProperty('previous');
    expect(frame.prop.get(encodePropKey('n', 'k'))?.previous).toEqual([E0]);
  });
});

describe('property version chain', () => {
  const SHAS = [SHA_A, SHA_B, SHA_C];

  /** Writes `values` in order to one key, each naming the version before it, and returns each version's event and reported link. */
  function writeChain(state: WarpState, values: readonly number[]): { events: EventId[]; links: Map<string, readonly EventId[]> } {
    const events: EventId[] = [];
    const links = new Map<string, readonly EventId[]>();
    values.forEach((value, index) => {
      const previous = index === 0 ? [] : [events[index - 1] as EventId];
      const extra = index === 0 ? [new NodeAdd('n', new Dot('alice', 1))] : [];
      const sha = SHAS[index % SHAS.length] as string;
      const lamport = index + 1;
      const { receipt } = applyWithReceipt(state, patchOf(lamport, [linked('x', value, previous)], extra), sha);
      const event = new EventId(lamport, 'alice', sha, extra.length);
      events.push(event);
      const reported = receipt.ops[extra.length]?.previous;
      expect(reported).toBeDefined();
      links.set(String(event.lamport), reported ?? []);
    });
    return { events, links };
  }

  it('links x = 3 to x = 1 to x = 0 to no previous event', () => {
    const state = WarpState.empty();
    const { events, links } = writeChain(state, [0, 1, 3]);
    const register = state.getEncodedProp(encodePropKey('n', 'x'));
    expect(register?.value).toBe(3);
    expect(register?.previous).toEqual([events[1]]);
    expect(links.get('3')).toEqual([events[1]]);
    expect(links.get('2')).toEqual([events[0]]);
    expect(links.get('1')).toEqual([]);
  });

  it('reaches the first write from any version and never loops, over random write orders', () => {
    let seed = 1334;
    const next = (bound: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    for (let round = 0; round < 25; round += 1) {
      const values = Array.from({ length: 2 + next(8) }, () => next(100));
      const { events, links } = writeChain(WarpState.empty(), values);
      for (const start of events) {
        const seen = new Set<string>();
        let at: readonly EventId[] = [start];
        while (at.length > 0) {
          const key = String((at[0] as EventId).lamport);
          expect(seen.has(key)).toBe(false);
          seen.add(key);
          at = links.get(key) ?? [];
        }
        expect(seen.has('1')).toBe(true);
      }
    }
  });
});
