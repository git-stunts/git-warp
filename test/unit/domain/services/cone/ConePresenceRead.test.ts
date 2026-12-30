import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import PresenceSelectionReader from '../../../../helpers/retained/PresenceSelectionReader.ts';

/*
 * What a selection over the persisted presence records reads (#1293). The
 * store refuses the record of every owner that must not be opened, so a read
 * of a nonmatching payload fails the test. The nonmatching owners are in the
 * same blocks as the matching ones.
 */

const NODES = 300;
const id = (position: number): string => `n${String(position).padStart(3, '0')}`;
const prop = (position: number, key: string): NodePropSet => new NodePropSet(id(position), key, position);
const positions = Array.from({ length: NODES }, (_unused, position) => position);

/** 300 nodes in one block: `dense` on every node, `sparse` on 3 of them, `cleared` set and then cleared on 3. */
async function nodes(): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  const root = await foldSelection(store, [
    selectionEntry('w1', positions.flatMap((position): PatchOp[] => [nodeAdd(id(position), 'w1', position + 1), prop(position, 'dense')])),
    selectionEntry('w1', [prop(7, 'sparse'), prop(150, 'sparse'), prop(299, 'sparse'), prop(8, 'sparse')]),
    selectionEntry('w1', [prop(7, 'cleared'), prop(8, 'cleared')]),
    selectionEntry('w1', [new PropertyClear(id(7), 'cleared'), new PropertyClear(id(8), 'cleared')]),
    // n008 keeps its bit from the write below, but it is dead: liveness excludes it before its payload.
    selectionEntry('w1', [new NodeRemove(id(8), ['w1:9'])]),
    selectionEntry('w1', [prop(8, 'sparse')]),
  ]);
  return { store, root };
}

/** Makes the store refuse the payload of every owner that is not in `allowed`. */
function allowOnly(store: InMemoryConeRecordStore, family: 'node' | 'edge', allowed: readonly ConeRecordKey[]): void {
  const permitted = new Set(allowed.map(String));
  const read = store.readRecords.bind(store);
  store.readRecords = async (root, keys) => {
    const forbidden = keys.filter((key) => key.family === family && !permitted.has(key.toString()));
    if (forbidden.length > 0) {
      throw new Error(`read of a nonmatching payload: ${forbidden.join(', ')}`);
    }
    return await read(root, keys);
  };
}

describe('presence read cost on nodes (#816 S3, #1293)', () => {
  it.each([
    { selector: 'absent', owners: [], hits: 0, misses: 1, live: 0, pages: 0 },
    { selector: 'cleared', owners: [], hits: 1, misses: 0, live: 0, pages: 0 },
    { selector: 'sparse', owners: [7, 150, 299], hits: 1, misses: 0, live: 1, pages: 2 },
    { selector: 'dense', owners: positions.filter((position) => position !== 8), hits: 1, misses: 0, live: 1, pages: 2 },
  ])('a $selector key opens only the records of its visible owners', async ({ selector, owners, hits, misses, live, pages }) => {
    const { store, root } = await nodes();
    allowOnly(store, 'node', owners.map((position) => ConeRecordKey.forNode(id(position))));
    const selection = await new PresenceSelectionReader(store).select(root, 'node', SelectionIndex.property(selector));
    expect(selection.owners).toEqual(owners.map(id));
    const { payloadBytes, ...counts } = selection.cost.fields;
    expect(counts).toEqual({
      directoryVisits: 2, blockHits: hits, blockMisses: misses, liveBlocks: live, addressPages: pages, endpointChecks: 0, payloads: owners.length,
    });
    expect(payloadBytes > 0).toBe(owners.length > 0);
  });

  it('refuses, at the store, a payload read outside the matching owners', async () => {
    // The control of the tests above: the store does refuse a decoy of the same block.
    const { store, root } = await nodes();
    allowOnly(store, 'node', [ConeRecordKey.forNode(id(7))]);
    await expect(new PresenceSelectionReader(store).select(root, 'node', SelectionIndex.property('sparse'))).rejects.toThrow('read of a nonmatching payload');
  });

  it('opens an owner once when two of its add-dots are live', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeAdd('a', 'w1', 2), new NodePropSet('a', 'title', 'x')])]);
    const { owners, cost } = await new PresenceSelectionReader(store).select(root, 'node', SelectionIndex.property('title'));
    expect([owners, cost.fields.payloads]).toEqual([['a'], 1]);
  });

  it('refuses a dot that two nodes tagged (#1022) before it reads a payload', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeAdd('b', 'w1', 1), new NodePropSet('a', 'title', 'x')])]);
    allowOnly(store, 'node', []);
    await expect(new PresenceSelectionReader(store).select(root, 'node', SelectionIndex.property('title'))).rejects.toMatchObject({ code: 'E_RETAINED_ADDRESS_DUPLICATE' });
  });
});

describe('presence read cost on edges (#816 S3, #1293)', () => {
  const key = (to: string): string => encodeEdgeKey('a', to, 'l');
  const content = (to: string, value: string | null): EdgePropSet => new EdgePropSet({ from: 'a', to, label: 'l', key: '_content', value });

  it('checks both endpoints before it opens an edge, and keeps an edge whose representative is dead', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [
      selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeAdd('b', 'w1', 2), nodeAdd('c', 'w1', 3), nodeAdd('d', 'w1', 4)]),
      selectionEntry('w1', [
        ...['b', 'c', 'd', 'gone'].map((to, position) => edgeAdd('a', to, 'l', new Dot('w1', 10 + position))),
        edgeAdd('a', 'b', 'l', new Dot('w1', 20)),
      ]),
      selectionEntry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'l', observedDots: ['w1:10'] }), new NodeRemove('c', ['w1:3'])]),
      selectionEntry('w1', [content('b', 'handle'), content('c', 'handle'), content('d', null), content('gone', 'handle')]),
    ]);
    allowOnly(store, 'edge', [ConeRecordKey.forEdge(key('b'))]);
    const reader = new PresenceSelectionReader(store);
    const bytes = await reader.select(root, 'edge', SelectionIndex.content());
    expect(bytes.owners).toEqual([key('b')]);
    expect(bytes.cost.fields).toMatchObject({ directoryVisits: 2, blockHits: 1, blockMisses: 0, liveBlocks: 0, addressPages: 1, endpointChecks: 4, payloads: 1 });
    allowOnly(store, 'edge', [ConeRecordKey.forEdge(key('b'))]);
    await expect(reader.select(root, 'edge', SelectionIndex.property('_content'))).rejects.toThrow('read of a nonmatching payload');
  });
});
