/** #1334: the previous-version link on the patch wire and in cone records. */
import { describe, expect, it } from 'vitest';
import { LWWRegister } from '../../../../src/domain/crdt/LWW.ts';
import ConeRecordError from '../../../../src/domain/errors/ConeRecordError.ts';
import PatchError from '../../../../src/domain/errors/PatchError.ts';
import ConeConcurrency from '../../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeConcurrentSet from '../../../../src/domain/services/cone/ConeConcurrentSet.ts';
import type ConeConcurrentValue from '../../../../src/domain/services/cone/ConeConcurrentValue.ts';
import ConeOverruledClears from '../../../../src/domain/services/cone/ConeOverruledClears.ts';
import ConeNodeRecord from '../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeEdgeRecord from '../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import { hydrateDecodedPatch } from '../../../../src/domain/services/PatchHydrator.ts';
import EdgePropSet from '../../../../src/domain/types/ops/EdgePropSet.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import PropSet from '../../../../src/domain/types/ops/PropSet.ts';
import PropertyClear from '../../../../src/domain/types/ops/PropertyClear.ts';
import type { PropValue } from '../../../../src/domain/types/PropValue.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../../../src/domain/utils/previousEvents.ts';
import ConeRecordCborCodec from '../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';

const SHA = 'c'.repeat(40);
const event = (lamport: number): EventId => new EventId(lamport, 'w1', SHA, 0);
const cbor = new CborCodec();

function roundTrip(ops: PropSet[]): readonly PropSet[] {
  const patch = new Patch({ writer: 'w1', lamport: 5, context: {}, ops });
  const decoded = hydrateDecodedPatch(cbor.decode(cbor.encode(patch)), undefined);
  return decoded.ops.filter((op): op is PropSet => op instanceof PropSet);
}

function wireSet(key: string, previous: readonly EventId[]): PropSet {
  return new PropSet({ node: 'n', key, value: 1, previous });
}

describe('previous events on the patch wire', () => {
  it('round-trips a first write, one predecessor and several as arrays of events', () => {
    const [first, one, many] = roundTrip([wireSet('a', []), wireSet('b', [event(1)]), wireSet('c', [event(2), event(1)])]);
    expect(first?.previous).toEqual([]);
    expect(one?.previous).toEqual([event(1)]);
    expect(many?.previous).toEqual([event(1), event(2)]);
  });

  it('writes each event as a record of its four fields, in an optional field of the operation', () => {
    const decoded = cbor.decode<{ ops: Array<{ previous?: unknown }> }>(cbor.encode(new Patch({ writer: 'w1', lamport: 5, context: {}, ops: [wireSet('b', [event(1)])] })));
    expect(decoded.ops[0]?.previous).toEqual([{ lamport: 1, writerId: 'w1', patchSha: SHA, opIndex: 0 }]);
  });

  it('decodes an old patch without the field and reports the link as missing, not empty', () => {
    const [old] = roundTrip([new PropSet('n', 'a', 1)]);
    expect(old).toBeDefined();
    expect(old?.previous).toBeUndefined();
    expect('previous' in (old ?? {})).toBe(false);
  });

  it('writes no bytes for a missing link, so an old patch re-encodes as it was', () => {
    const missing = cbor.encode(new PropSet('n', 'a', 1));
    const empty = cbor.encode(wireSet('a', []));
    expect(empty.byteLength).toBeGreaterThan(missing.byteLength);
    expect(cbor.decode<{ previous?: unknown }>(missing)).not.toHaveProperty('previous');
  });

  it('refuses a decoded link that is not an array of events', () => {
    const decode = (previous: unknown): unknown => hydrateDecodedPatch({
      schema: 2, writer: 'w1', lamport: 1, context: {},
      ops: [{ type: 'PropSet', node: 'n', key: 'a', value: 1, previous }],
    }, undefined);
    expect(() => decode('x')).toThrow(PatchError);
    expect(() => decode([{ lamport: 1 }])).toThrow(PatchError);
    expect(() => decode([[0, 'w1', SHA, 0]])).toThrow(PatchError);
    expect(() => decode([{ lamport: 1, writerId: 'w1', patchSha: SHA, opIndex: 'x' }])).toThrow(PatchError);
    expect(() => decode(null)).toThrow(PatchError);
  });

  it('decodes the largest link, and refuses a larger one before it reads its events', () => {
    const events = Array.from({ length: PREVIOUS_EVENTS_LIMIT }, (_, opIndex) => ({ lamport: 1, writerId: 'w1', patchSha: SHA, opIndex }));
    const decode = (type: string, previous: unknown) => hydrateDecodedPatch({
      schema: 3, writer: 'w1', lamport: 1, context: {}, ops: [{ type, node: 'n', from: 'a', to: 'b', label: 'l', key: 'k', value: 1, previous }],
    }, undefined);
    for (const type of ['PropSet', 'NodePropSet', 'EdgePropSet', 'PropertyClear']) {
      expect((decode(type, events).ops[0] as PropSet).previous).toHaveLength(PREVIOUS_EVENTS_LIMIT);
      expect(() => decode(type, [...events, null])).toThrow(/at most 4096 events/u);
    }
  });

  it('round-trips the link of a clear, reads an old clear as missing, and writes it as it was written before', () => {
    const ops = [new PropertyClear('n', 'old'), new PropertyClear({ node: 'n', key: 'first', previous: [] }), new PropertyClear({ node: 'n', key: 'linked', previous: [event(2), event(1)] })];
    const bytes = cbor.encode(new Patch({ writer: 'w1', lamport: 5, context: {}, ops }));
    const [old, first, linked] = hydrateDecodedPatch(cbor.decode(bytes), undefined).ops;
    expect(old).toBeInstanceOf(PropertyClear);
    expect(old).not.toHaveProperty('previous');
    expect(first).toMatchObject({ previous: [] });
    expect(linked).toMatchObject({ previous: [event(1), event(2)] });
    expect(cbor.decode<{ ops: object[] }>(bytes).ops[0]).not.toHaveProperty('previous');
  });

  it('decodes the link of canonical node and edge property ops', () => {
    const patch = new Patch({
      writer: 'w1', lamport: 5, context: {},
      ops: [
        new NodePropSet({ node: 'n', key: 'a', value: 1, previous: [event(1)] }),
        new EdgePropSet({ from: 'a', to: 'b', label: 'l', key: 'k', value: 1, previous: [] }),
        new NodePropSet('n', 'b', 1),
        new EdgePropSet({ from: 'a', to: 'b', label: 'l', key: 'm', value: 1 }),
      ],
    });
    const [node, edge, oldNode, oldEdge] = hydrateDecodedPatch(cbor.decode(cbor.encode(patch)), undefined).ops;
    expect(node).toMatchObject({ previous: [event(1)] });
    expect(edge).toMatchObject({ previous: [] });
    expect(oldNode).not.toHaveProperty('previous');
    expect(oldEdge).not.toHaveProperty('previous');
  });
});

describe('previous events in cone records', () => {
  const codec = new ConeRecordCborCodec(cbor);
  const registers = new Map<string, LWWRegister<PropValue>>([
    ['cleared', LWWRegister.clear<PropValue>(event(6))],
    ['cleared-first', LWWRegister.clear<PropValue>(event(7), [])],
    ['cleared-linked', LWWRegister.clear<PropValue>(event(8), [event(2), event(1)])],
    ['null-linked', LWWRegister.set<PropValue>(event(9), null, [event(1)])],
    ['missing', LWWRegister.set<PropValue>(event(3), 1)],
    ['first', LWWRegister.set<PropValue>(event(4), 2, [])],
    ['linked', LWWRegister.set<PropValue>(event(5), 3, [event(2), event(1)])],
  ]);
  const node = new ConeNodeRecord({ nodeId: 'n', addDots: new Set(['w1:1']), tombstones: new Set<string>(), birth: event(1), clear: null, props: registers });

  it('keeps each register link in a record, with missing distinct from empty', () => {
    expect(node.props.get('missing')?.previous).toBeUndefined();
    expect(node.props.get('first')?.previous).toEqual([]);
    expect(node.props.get('linked')?.previous).toEqual([event(1), event(2)]);
    expect(node.props.get('cleared')).toMatchObject({ cleared: true });
  });

  it('round-trips each register link, with missing distinct from empty', () => {
    const decoded = codec.decode(codec.encode(node));
    expect(decoded).toBeInstanceOf(ConeNodeRecord);
    const { props } = decoded as ConeNodeRecord;
    expect(props.get('missing')).toMatchObject({ value: 1, cleared: false });
    expect(props.get('missing')?.previous).toBeUndefined();
    expect(props.get('first')?.previous).toEqual([]);
    expect(props.get('linked')?.previous).toEqual([event(1), event(2)]);
    expect(props.get('linked')).toMatchObject({ value: 3, eventId: event(5) });
    expect(props.get('cleared')).toMatchObject({ cleared: true });
    expect(props.get('cleared')?.previous).toBeUndefined();
    expect(props.get('cleared-first')).toMatchObject({ cleared: true, previous: [] });
    expect(props.get('cleared-linked')).toMatchObject({ cleared: true, value: null, eventId: event(8), previous: [event(1), event(2)] });
    expect(props.get('null-linked')).toMatchObject({ cleared: false, value: null, previous: [event(1)] });
  });

  it('writes a register without a link as it was written before, a link as a fourth entry of event tuples, and a mark after the link of a clear', () => {
    const wire = cbor.decode<{ props: unknown[][] }>(codec.encode(node));
    expect(wire.props).toEqual([
      ['cleared', [6, 'w1', SHA, 0]],
      ['cleared-first', [7, 'w1', SHA, 0], null, [], true],
      ['cleared-linked', [8, 'w1', SHA, 0], null, [[1, 'w1', SHA, 0], [2, 'w1', SHA, 0]], true],
      ['first', [4, 'w1', SHA, 0], 2, []],
      ['linked', [5, 'w1', SHA, 0], 3, [[1, 'w1', SHA, 0], [2, 'w1', SHA, 0]]],
      ['missing', [3, 'w1', SHA, 0], 1],
      ['null-linked', [9, 'w1', SHA, 0], null, [[1, 'w1', SHA, 0]]],
    ]);
  });

  it('writes the overruled clears of a register beside its sets, and no field for a register without one (#1669)', () => {
    const sets = new Map([['k', ConeConcurrentSet.empty<ConeConcurrentValue>()]]);
    const nested = (concurrency: ConeConcurrency): { c?: unknown } => {
      const wire = cbor.decode<{ conc: { b: Uint8Array } }>(codec.encode(node.withConcurrency(concurrency)));
      return cbor.decode<{ c?: unknown }>(wire.conc.b);
    };
    const without = new ConeConcurrency({ registers: sets, lifecycle: ConeConcurrentSet.empty() });
    expect(Object.keys(nested(without)).sort()).toEqual(['l', 'r']);
    const held = without.withOverruledClears('k', new ConeOverruledClears([event(2), event(1)])).withOverruledClears('m', new ConeOverruledClears(null));
    expect(nested(held).c).toEqual([['k', [[1, 'w1', SHA, 0], [2, 'w1', SHA, 0]]], ['m', null]]);
    const decoded = codec.decode(codec.encode(node.withConcurrency(held))) as ConeNodeRecord;
    expect(decoded.concurrency.equals(held)).toBe(true);
    expect(decoded.concurrency.overruledClears('m').limitPassed).toBe(true);
    const without1 = codec.decode(codec.encode(node.withConcurrency(without))) as ConeNodeRecord;
    expect(without1.concurrency.overruledClears('k').isEmpty()).toBe(true);
  });

  it.each([['a register with no event', [['k', []]]], ['a register with no name', [['', null]]], ['an event of another shape', [['k', [[1]]]]], ['a value that is no list', 1]])('names %s among stored overruled clears as a corrupt record', (_name, clears) => {
    const b = cbor.encode({ r: [], l: { m: [], o: [], x: [] }, c: clears });
    const bytes = cbor.encode({ kind: 'node', id: 'n', adds: [], tombs: [], birth: null, clear: null, props: [], conc: { k: [], l: false, b } });
    expect(() => (codec.decode(bytes) as ConeNodeRecord).concurrency.overruledClears('k')).toThrowError(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
  });

  it('round-trips the register links of an edge record', () => {
    const edge = new ConeEdgeRecord({
      edgeKey: encodeEdgeKey('a', 'b', 'l'), addDots: new Set(['w1:2']), tombstones: new Set<string>(), birth: event(2), remove: null, props: registers,
    });
    const decoded = codec.decode(codec.encode(edge));
    expect((decoded as ConeEdgeRecord).props.get('linked')?.previous).toEqual([event(1), event(2)]);
    expect((decoded as ConeEdgeRecord).props.get('cleared-linked')).toMatchObject({ cleared: true, previous: [event(1), event(2)] });
  });

  it('refuses a stored register whose value is unsupported, with or without a link', () => {
    const stored = (props: unknown[][]): Uint8Array => cbor.encode({ kind: 'node', id: 'n', adds: [], tombs: [], birth: null, clear: null, props });
    expect(() => codec.decode(stored([['k', [1, 'w1', SHA, 0], undefined, []]]))).toThrow('unsupported value');
    expect(() => codec.decode(stored([['k', [1, 'w1', SHA, 0], undefined]]))).toThrow('unsupported value');
    expect(() => codec.decode(stored([['k', null, 1, []]]))).toThrow('property register without an event');
    expect(() => codec.decode(stored([['k', [1, 'w1', SHA, 0], 1, 'x']]))).toThrow(ConeRecordError);
    expect(() => codec.decode(stored([['k', [1, 'w1', SHA, 0], 1, [], true]]))).toThrow(ConeRecordError);
    expect(() => codec.decode(stored([['k', [1, 'w1', SHA, 0], null, [], false]]))).toThrow(ConeRecordError);
    expect(() => codec.decode(stored([['k', null, null, [], true]]))).toThrow('property register without an event');
  });
});
