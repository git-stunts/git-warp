import { describe, expect, it, vi } from 'vitest';
import { LabelShard } from '../../../../src/domain/artifacts/LabelShard.ts';
import { MetaShard } from '../../../../src/domain/artifacts/MetaShard.ts';
import { NodeLifecycleReceipt } from '../../../../src/domain/artifacts/NodeLifecycleReceipt.ts';
import { NodeLifecycleShard } from '../../../../src/domain/artifacts/NodeLifecycleShard.ts';
import { PropertyShard } from '../../../../src/domain/artifacts/PropertyShard.ts';
import { ReceiptShard } from '../../../../src/domain/artifacts/ReceiptShard.ts';
import TombstonedDotLimits from '../../../../src/domain/artifacts/TombstonedDotLimits.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import type CodecValue from '../../../../src/domain/types/codec/CodecValue.ts';

const RECEIPT = { version: 1, nodeCount: 2, labelCount: 1, shardCount: 3 };
const LIFECYCLE_RECEIPT_COUNTS = { nodeCount: 2, shardCount: 1, floatingTombstones: [], hiddenEdgeShardCount: 0, hiddenEdgeLimit: 1024 };
const LIFECYCLE_RECEIPT = { ...LIFECYCLE_RECEIPT_COUNTS, tombstonedDotLimits: TombstonedDotLimits.of([]) };
const META = { shardKey: 'aa', nodeToGlobal: [], nextLocalId: 1, alive: new Uint8Array(0) };

function invalidShard(message: string): object {
  return expect.objectContaining({ code: 'E_INVALID_SHARD', message: expect.stringContaining(message) });
}

/** Builds a shard from a payload that the static type excludes, as a decoded shard can be. */
function build(shard: Function, fields: { readonly [key: string]: CodecValue }): object {
  return Reflect.construct(shard, [fields]);
}

const NOT_COUNTS: Array<[string, CodecValue]> = [
  ['a negative number', -1],
  ['a fraction', 1.5],
  ['NaN', Number.NaN],
  ['infinity', Number.POSITIVE_INFINITY],
  ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['a numeric string', '1'],
  ['null', null],
  ['undefined', undefined],
];

const NOT_ID_TABLES: Array<[string, CodecValue]> = [
  ['undefined', undefined],
  ['a map', { A: 1 }],
  ['a string entry', ['A1']],
  ['a null entry', [null]],
  ['an entry without an id', [['A']]],
  ['an entry with a third member', [['A', 1, 2]]],
  ['an entry whose name is a number', [[1, 1]]],
  ['a negative id', [['A', -1]]],
  ['a fractional id', [['A', 0.5]]],
  ['a string id after a valid entry', [['A', 1], ['B', '2']]],
];

describe('ReceiptShard payload', () => {
  it('keeps zero counts and positive counts', () => {
    expect(new ReceiptShard({ version: 1, nodeCount: 0, labelCount: 0, shardCount: 0 }))
      .toMatchObject({ version: 1, nodeCount: 0, labelCount: 0, shardCount: 0 });
    expect(new ReceiptShard(RECEIPT)).toMatchObject(RECEIPT);
  });

  describe.each(['nodeCount', 'labelCount', 'shardCount'])('%s', (field) => {
    it.each(NOT_COUNTS)('refuses %s', (_name, value) => {
      expect(() => build(ReceiptShard, { ...RECEIPT, [field]: value }))
        .toThrow(invalidShard(`ReceiptShard ${field} must be a non-negative integer`));
    });
  });

  it.each<[string, CodecValue]>([...NOT_COUNTS, ['zero', 0]])('refuses %s as the version', (_name, value) => {
    expect(() => build(ReceiptShard, { ...RECEIPT, version: value }))
      .toThrow(invalidShard('ReceiptShard version must be a positive integer'));
  });
});

describe('MetaShard payload', () => {
  it('keeps the id table that a writer supplies', () => {
    const nodeToGlobal: Array<[string, number]> = [['A', 0], ['B', 0xff000001]];

    expect(new MetaShard({ ...META, nodeToGlobal }).nodeToGlobal).toBe(nodeToGlobal);
  });

  it.each(NOT_ID_TABLES)('refuses an id table that is or holds %s', (_name, value) => {
    expect(() => build(MetaShard, { ...META, nodeToGlobal: value }))
      .toThrow(invalidShard('MetaShard nodeToGlobal must be a list of [name, id] entries'));
  });

  it.each(NOT_COUNTS)('refuses %s as the next local id', (_name, value) => {
    expect(() => build(MetaShard, { ...META, nextLocalId: value }))
      .toThrow(invalidShard('MetaShard nextLocalId must be a non-negative integer'));
  });
});

describe('LabelShard payload', () => {
  it('keeps the label table that a writer supplies', () => {
    const labels: Array<[string, number]> = [['', 0], ['knows', 1]];

    expect(new LabelShard({ labels }).labels).toBe(labels);
  });

  it.each(NOT_ID_TABLES)('refuses a label table that is or holds %s', (_name, value) => {
    expect(() => build(LabelShard, { labels: value }))
      .toThrow(invalidShard('LabelShard labels must be a list of [name, id] entries'));
  });
});

describe('PropertyShard payload', () => {
  it('keeps property records, with or without a prototype, and does not read their values', () => {
    const bare = Object.assign(Object.create(null), { name: 'Bob' });
    const readValue = vi.fn();
    const guarded = Object.defineProperty({}, 'name', { enumerable: true, get: readValue });
    const entries: PropertyShard['entries'] = [['A', guarded], ['B', bare], ['C', {}]];

    expect(new PropertyShard({ shardKey: 'aa', entries }).entries).toBe(entries);
    expect(readValue).not.toHaveBeenCalled();
  });

  it.each<[string, CodecValue]>([
    ['undefined', undefined],
    ['a map', { A: {} }],
    ['a null entry', [null]],
    ['an entry without properties', [['A']]],
    ['an entry with a third member', [['A', {}, {}]]],
    ['an entry whose node id is a number', [[1, {}]]],
    ['null properties', [['A', null]]],
    ['a property list', [['A', [['k', 'v']]]]],
    ['property bytes', [['A', new Uint8Array([1])]]],
    ['a property string after a valid entry', [['A', {}], ['B', 'k=v']]],
  ])('refuses entries that are or hold %s', (_name, value) => {
    expect(() => build(PropertyShard, { shardKey: 'aa', entries: value }))
      .toThrow(invalidShard('PropertyShard entries must be a list of [nodeId, properties] entries'));
  });
});

describe('NodeLifecycleReceipt payload', () => {
  it('keeps zero lifecycle counts and positive lifecycle counts', () => {
    expect(new NodeLifecycleReceipt({ ...LIFECYCLE_RECEIPT, nodeCount: 0, shardCount: 0 }))
      .toMatchObject({ nodeCount: 0, shardCount: 0 });
    expect(new NodeLifecycleReceipt(LIFECYCLE_RECEIPT)).toMatchObject(LIFECYCLE_RECEIPT);
  });

  it.each(NOT_COUNTS)('refuses %s as the lifecycle nodeCount', (_name, value) => {
    const construct = () => build(NodeLifecycleReceipt, { ...LIFECYCLE_RECEIPT_COUNTS, nodeCount: value });

    expect(construct).toThrow(WarpError);
    expect(construct).toThrow(invalidShard('Node lifecycle receipt nodeCount must be a non-negative integer'));
  });

  it.each(NOT_COUNTS)('refuses %s as the lifecycle shardCount', (_name, value) => {
    const construct = () => build(NodeLifecycleReceipt, { ...LIFECYCLE_RECEIPT_COUNTS, shardCount: value });

    expect(construct).toThrow(WarpError);
    expect(construct).toThrow(invalidShard('Node lifecycle receipt shardCount must be a non-negative integer'));
  });
});

describe('NodeLifecycleShard payload', () => {
  it.each<[string, CodecValue]>([
    ['undefined', undefined],
    ['a map', {}],
    ['a string', ''],
  ])('refuses %s in place of the record list', (_name, value) => {
    expect(() => build(NodeLifecycleShard, { shardKey: 'aa', records: value }))
      .toThrow(invalidShard('Node lifecycle shard records must be a list'));
  });
});
