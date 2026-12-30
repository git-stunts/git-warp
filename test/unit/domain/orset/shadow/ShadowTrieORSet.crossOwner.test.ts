/**
 * #1120: a remove tombstones its observed dots whichever element holds them,
 * as the in-memory ORSet and the `full-v7` state do. The engine remembers a
 * tombstoned dot that the named element does not hold. Reads apply it at
 * once without a scan, an add of it arrives tombstoned, and one leaf scan
 * (`settle`) stores it under the element that holds it before a flush.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import AddedDotWatermark from '../../../../../src/domain/orset/shadow/AddedDotWatermark.ts';
import ShadowTrieORSet from '../../../../../src/domain/orset/shadow/ShadowTrieORSet.ts';
import TrieCursor from '../../../../../src/domain/orset/trie/TrieCursor.ts';
import TrieFlusher from '../../../../../src/domain/orset/trie/TrieFlusher.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

const DOT = new Dot('zed', 1);
const ENCODED = encodeDot(DOT);
const OTHER = new Dot('zed', 2);

function cursorOn(store: InMemoryTrieStore, rootOid: string | null = null): TrieCursor {
  return new TrieCursor({ rootOid, store, geometry: TrieGeometry.default16way(), codec: cborCodec });
}

function engineOn(store: InMemoryTrieStore, rootOid: string | null = null): ShadowTrieORSet {
  return new ShadowTrieORSet({ cursor: cursorOn(store, rootOid), flusher: new TrieFlusher({ store, codec: cborCodec }) });
}

async function scanned(engine: ShadowTrieORSet): Promise<string[]> {
  const out: string[] = [];
  for await (const element of engine.scan()) { out.push(element); }
  return out.sort();
}

async function scannedStates(engine: ShadowTrieORSet): Promise<Record<string, { dots: string[]; tombstonedDots: string[] }>> {
  const out: Record<string, { dots: string[]; tombstonedDots: string[] }> = {};
  for await (const state of engine.scanElementStates()) {
    out[state.element] = { dots: [...state.dots].sort(), tombstonedDots: [...state.tombstonedDots].sort() };
  }
  return out;
}

/** The holder's dot is live in the trie; `named` is removed with that dot. */
async function crossOwnerRemove(store = new InMemoryTrieStore()): Promise<ShadowTrieORSet> {
  const engine = engineOn(store);
  await engine.add('holder', DOT);
  await engine.add('other', OTHER);
  await engine.removeElement('named', new Set([ENCODED]));
  return engine;
}

describe('ShadowTrieORSet cross-owner remove (#1120)', () => {
  it('deletes the element that holds the dot, not the named element, on every read and without a scan', async () => {
    const engine = await crossOwnerRemove();

    expect({
      contains: await engine.contains('holder'),
      dots: [...await engine.getDots('holder')],
      tombstoned: [...(await engine.getElementState('holder'))?.tombstonedDots ?? []],
      scan: await scanned(engine),
      states: await scannedStates(engine),
    }).toEqual({
      contains: false,
      dots: [],
      tombstoned: [ENCODED],
      scan: ['other'],
      states: {
        holder: { dots: [], tombstonedDots: [ENCODED] },
        named: { dots: [], tombstonedDots: [ENCODED] },
        other: { dots: [encodeDot(OTHER)], tombstonedDots: [] },
      },
    });
    expect(engine.leafScanCount()).toBe(0);
  });

  it('keeps the other dots of the element that holds the tombstoned dot', async () => {
    const engine = await crossOwnerRemove();
    await engine.add('holder', new Dot('zed', 3));

    expect({
      contains: await engine.contains('holder'),
      dots: [...await engine.getDots('holder')],
      otherDots: [...await engine.getDots('other')],
      missing: { contains: await engine.contains('absent'), dots: [...await engine.getDots('absent')] },
    }).toEqual({
      contains: true,
      dots: ['zed:3'],
      otherDots: [encodeDot(OTHER)],
      missing: { contains: false, dots: [] },
    });
  });

  it('settle stores the tombstone under the element that holds the dot, with one counted leaf scan', async () => {
    const store = new InMemoryTrieStore();
    const engine = await crossOwnerRemove(store);

    await engine.settle();
    await engine.settle();
    const { rootOid } = await engine.flush();

    // A reader without the engine's memory: a plain cursor on the flushed root.
    const plain = cursorOn(store, rootOid);
    expect({
      holder: await plain.contains('holder'),
      holderTombstones: [...(await plain.getElementState('holder'))?.tombstonedDots ?? []],
      other: await plain.contains('other'),
      leafScans: engine.leafScanCount(),
    }).toEqual({ holder: false, holderTombstones: [ENCODED], other: true, leafScans: 1 });
  });

  it('flush settles first', async () => {
    const store = new InMemoryTrieStore();
    const engine = await crossOwnerRemove(store);

    const { rootOid } = await engine.flush();

    expect({ holder: await cursorOn(store, rootOid).contains('holder'), other: await cursorOn(store, rootOid).contains('other') })
      .toEqual({ holder: false, other: true });
    expect(engine.leafScanCount()).toBe(1);
  });

  it('prepareFlush does not settle, so the caller settles before it bounds the flush', async () => {
    const store = new InMemoryTrieStore();
    const engine = await crossOwnerRemove(store);

    const dirtyBefore = engine.dirtyPageCount();
    const prepared = await engine.prepareFlush();

    expect({ leafScans: engine.leafScanCount(), dirty: engine.dirtyPageCount() }).toEqual({ leafScans: 0, dirty: dirtyBefore });
    expect(await cursorOn(store, prepared.rootOid).contains('holder')).toBe(true);
    expect(await engine.contains('holder')).toBe(false);
  });

  it('an add after a cross-owner remove arrives tombstoned, and needs no settle scan', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.removeElement('named', new Set([ENCODED]));
    await engine.add('holder', DOT);

    const { rootOid } = await engine.flush();

    expect({ contains: await engine.contains('holder'), persisted: await cursorOn(store, rootOid).contains('holder') })
      .toEqual({ contains: false, persisted: false });
    expect(engine.leafScanCount()).toBe(0);
  });

  it('an early remove whose add arrives under the named element needs no scan', async () => {
    const engine = engineOn(new InMemoryTrieStore());
    await engine.removeElement('named', new Set([ENCODED]));
    await engine.add('named', DOT);
    await engine.settle();

    expect({ contains: await engine.contains('named'), leafScans: engine.leafScanCount() })
      .toEqual({ contains: false, leafScans: 0 });
  });

  // The engine cannot tell this dot from one that another element holds, so it scans.
  it('an early remove whose add does not arrive pays the settle scan, and changes no other element', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.add('other', OTHER);
    await engine.removeElement('named', new Set([ENCODED]));

    const { rootOid } = await engine.flush();

    const plain = cursorOn(store, rootOid);
    expect({
      other: await plain.contains('other'),
      namedTombstones: [...(await plain.getElementState('named'))?.tombstonedDots ?? []],
      leafScans: engine.leafScanCount(),
    }).toEqual({ other: true, namedTombstones: [ENCODED], leafScans: 1 });
  });

  it('adopted base tombstones tombstone an add on retained roots without a leaf scan', async () => {
    const store = new InMemoryTrieStore();
    const first = engineOn(store);
    await first.removeElement('named', new Set([ENCODED]));
    const { rootOid } = await first.flush();

    const reopened = engineOn(store, rootOid);
    reopened.adoptTombstones([ENCODED]);
    await reopened.add('holder', DOT);

    expect({ contains: await reopened.contains('holder'), leafScans: reopened.leafScanCount() })
      .toEqual({ contains: false, leafScans: 0 });
  });

  it('retained roots opened without their base tombstones cost one counted leaf scan on the first add', async () => {
    const store = new InMemoryTrieStore();
    const first = engineOn(store);
    await first.removeElement('named', new Set([ENCODED]));
    const { rootOid } = await first.flush();

    const reopened = engineOn(store, rootOid);
    expect(reopened.leafScanCount()).toBe(0);
    await reopened.add('holder', DOT);
    const afterFirstAdd = reopened.leafScanCount();
    await reopened.add('other', OTHER);

    expect({
      holder: await reopened.contains('holder'),
      other: await reopened.contains('other'),
      afterFirstAdd,
      afterSecondAdd: reopened.leafScanCount(),
    }).toEqual({ holder: false, other: true, afterFirstAdd: 1, afterSecondAdd: 1 });
  });

  it('an engine on an empty trie knows there are no tombstones: an add costs no leaf scan', async () => {
    const engine = engineOn(new InMemoryTrieStore());
    await engine.add('holder', DOT);

    expect({ contains: await engine.contains('holder'), leafScans: engine.leafScanCount() })
      .toEqual({ contains: true, leafScans: 0 });
  });
});

/**
 * Stored history can hold one dot on more than one element (#1022). A remove
 * of one of them lists a dot that the others hold too, so it ends them all.
 */
describe('ShadowTrieORSet shared dots (#1120)', () => {
  async function alive(engine: ShadowTrieORSet, store: InMemoryTrieStore): Promise<{ before: string[]; after: string[] }> {
    const before = await scanned(engine);
    const { rootOid } = await engine.flush();
    return { before, after: await scanned(engineOn(store, rootOid)) };
  }

  it('a remove of one holder ends the other holders of the dot', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.add('keep', DOT);
    await engine.add('drop', DOT);
    await engine.add('other', OTHER);
    await engine.removeElement('drop', new Set([ENCODED]));

    expect(await alive(engine, store)).toEqual({ before: ['other'], after: ['other'] });
  });

  it('an add of a dot that an earlier ordinary remove tombstoned arrives tombstoned', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.add('drop', DOT);
    await engine.removeElement('drop', new Set([ENCODED]));
    await engine.add('late', DOT);

    expect(await alive(engine, store)).toEqual({ before: [], after: [] });
    // One scan learned the tombstone that only the trie recorded.
    expect(engine.leafScanCount()).toBe(1);
  });

  it('a second add of an unsettled dot does not bring its first holder back', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.add('first', DOT);
    await engine.removeElement('named', new Set([ENCODED]));
    await engine.add('second', DOT);

    expect(await alive(engine, store)).toEqual({ before: [], after: [] });
  });

  it('a remove on a retained trie ends the other holders of the dot', async () => {
    const store = new InMemoryTrieStore();
    const first = engineOn(store);
    await first.add('keep', DOT);
    await first.add('drop', DOT);
    const { rootOid } = await first.flush();

    const reopened = engineOn(store, rootOid);
    reopened.adoptTombstones([]);
    await reopened.removeElement('drop', new Set([ENCODED]));

    expect(await alive(reopened, store)).toEqual({ before: [], after: [] });
  });

  it('an ordinary remove, and an add after it, cost no scan while each dot is added once', async () => {
    const engine = engineOn(new InMemoryTrieStore());
    await engine.add('drop', DOT);
    await engine.removeElement('drop', new Set([ENCODED]));
    await engine.add('other', OTHER);
    await engine.settle();

    expect({ alive: await scanned(engine), leafScans: engine.leafScanCount() }).toEqual({ alive: ['other'], leafScans: 0 });
  });

  it('settle returns the elements that it leaves without a live dot', async () => {
    const engine = await crossOwnerRemove();
    await engine.removeElement('named', new Set([encodeDot(OTHER)]));
    await engine.add('other', new Dot('zed', 3));

    expect([await engine.settle(), await engine.settle()]).toEqual([['holder'], []]);
  });

  it('settle still returns a holder that a later remove of the same dot names', async () => {
    const engine = await crossOwnerRemove();
    await engine.removeElement('holder', new Set([ENCODED]));

    expect(await engine.settle()).toEqual(['holder']);
  });

  it('settle still returns a holder whose dot is added again', async () => {
    const engine = await crossOwnerRemove();
    await engine.add('holder', DOT);

    expect(await engine.settle()).toEqual(['holder']);
  });

  it('a second remove of a settled dot costs no second scan', async () => {
    const engine = await crossOwnerRemove();
    await engine.settle();
    await engine.removeElement('another', new Set([ENCODED]));

    expect({ settled: await engine.settle(), leafScans: engine.leafScanCount() }).toEqual({ settled: [], leafScans: 1 });
  });

  it('a remove that names no element tombstones a dot that is added later', async () => {
    const engine = engineOn(new InMemoryTrieStore());
    await engine.remove(new Set([ENCODED]));
    await engine.add('late', DOT);

    expect(await engine.contains('late')).toBe(false);
  });

  it('a remove skips an observed string that is not a dot', async () => {
    const engine = engineOn(new InMemoryTrieStore());
    await engine.add('other', OTHER);
    await engine.removeElement('other', new Set(['not a dot']));

    expect({ alive: await scanned(engine), settled: await engine.settle(), leafScans: engine.leafScanCount() })
      .toEqual({ alive: ['other'], settled: [], leafScans: 0 });
  });
});

describe('AddedDotWatermark (#1120)', () => {
  it('reports a dot that is not above the highest counter of its writer', () => {
    const watermark = new AddedDotWatermark();

    expect([
      new Dot('zed', 2), new Dot('abe', 1), new Dot('zed', 5), new Dot('zed', 5), new Dot('zed', 3), new Dot('zed', 6),
    ].map((dot) => watermark.record(dot))).toEqual([false, false, false, true, true, false]);
  });
});

describe('TrieCursor.hasPersistedRoot (#1120)', () => {
  it('is false on an empty trie and true on a flushed root', async () => {
    const store = new InMemoryTrieStore();
    const engine = engineOn(store);
    await engine.add('holder', DOT);
    const { rootOid } = await engine.flush();

    expect({ empty: cursorOn(store).hasPersistedRoot(), flushed: cursorOn(store, rootOid).hasPersistedRoot() })
      .toEqual({ empty: false, flushed: true });
  });
});
