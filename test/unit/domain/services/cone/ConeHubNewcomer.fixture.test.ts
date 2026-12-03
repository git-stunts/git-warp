import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * Regression fixture for the hub-newcomer worst case (#816 ruling of
 * 2026-12-03). Later stages must keep it green. Its 0/1/8 property-key
 * loop passes trivially in S2 and does not discriminate the S3 bound
 * (3D + Kb, not KD + Kb); S3 must replace it with a case whose per-key
 * directories the listed writers already fill (#816 hub ruling).
 */

/** Listed writers: two full directory pages, so the newcomer's entry makes a third and shifts every entry. */
const LISTED = 2 * SELECTION_DIRECTORY_PAGE_SIZE;
const PAGES_AFTER_NEWCOMER = Math.ceil((LISTED + 1) / SELECTION_DIRECTORY_PAGE_SIZE);
const PROPERTY_KEYS = 8;
const CHUNK = 65_536;
const BLOCK = 1_024;

/** A writer id of the generated form that sorts at `index`; index 0 sorts before every listed writer. */
const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;
const NEWCOMER = writerAt(0);

let shas = 0;
function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

const intoHub = (writer: string, counter: number, from = `n-${writer}`): EdgeAdd =>
  new EdgeAdd({ from, to: 'hub', label: 'cites', dot: new Dot(writer, counter) });

/** A store holding the hub and LISTED writers that each added one edge into it. */
async function listedHub(): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  const fill = [entry(writerAt(1), [new NodeAdd('hub', new Dot(writerAt(1), 1))])];
  for (let index = 1; index <= LISTED; index += 1) {
    fill.push(entry(writerAt(index), [intoHub(writerAt(index), 2)]));
  }
  for (const patch of fill) {
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  }
  return { store, root: await session.commit() };
}

/** Folds one patch as one write; returns the directory pages it rewrote, counted by index and OR-Set. */
async function directoryPagesOf(store: InMemoryConeRecordStore, root: ConeRoot, patch: PatchEntry): Promise<{ root: ConeRoot; pages: Map<string, number> }> {
  const staged: ConeRecord[] = [];
  const write = store.writeRecords.bind(store);
  store.writeRecords = async (at, records) => {
    staged.push(...records);
    return await write(at, records);
  };
  const session = new ConeFoldSession({ store, root });
  expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  const next = await session.commit();
  store.writeRecords = write;
  const pages = new Map<string, number>();
  for (const record of staged) {
    if (record instanceof SelectionDirectoryPage) {
      const name = `${record.index.toString()} ${record.set}`;
      pages.set(name, (pages.get(name) ?? 0) + 1);
    }
  }
  return { root: next, pages: new Map([...pages].sort(([left], [right]) => left.localeCompare(right))) };
}

const properties = (count: number): NodePropSet[] =>
  Array.from({ length: count }, (_unused, key) => new NodePropSet('hub', `key-${String(key)}`, key));

describe('hub-newcomer regression fixture (#816)', () => {
  it('a newcomer that sorts first rewrites three whole directories, with 0, 1 or 8 property keys on the hub (S2 indexes none)', async () => {
    const expected = new Map([
      [`in/hub edge`, PAGES_AFTER_NEWCOMER], [`label/cites edge`, PAGES_AFTER_NEWCOMER], [`live edge`, PAGES_AFTER_NEWCOMER], [`out/n-${NEWCOMER} edge`, 1],
    ]);
    for (const keys of [0, 1, PROPERTY_KEYS]) {
      const { store, root } = await listedHub();
      const { pages } = await directoryPagesOf(store, root, entry(NEWCOMER, [intoHub(NEWCOMER, 1), ...properties(keys)]));
      expect(pages, `${String(keys)} property keys`).toEqual(expected);
    }
  });

  it('later writes by a listed writer rewrite no directory page while they stay in its blocks of indexes where it already has entries', async () => {
    const listed = await listedHub();
    let { root } = await directoryPagesOf(listed.store, listed.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    for (let counter = 2; counter <= 20; counter += 1) {
      const writer = counter % 2 === 0 ? NEWCOMER : writerAt(LISTED);
      const next = await directoryPagesOf(listed.store, root, entry(writer, [intoHub(writer, counter + 2, 'n-shared'), ...properties(PROPERTY_KEYS)]));
      const ownOut = counter <= 3 ? 1 : 0;
      expect([...next.pages.values()].reduce((sum, count) => sum + count, 0), `write ${String(counter)}`).toBe(ownOut);
      root = next.root;
    }
  });

  it('a listed writer\'s first edge into a populated hub or label rewrites that directory from its entry onward', async () => {
    // The writer that sorts first is already listed (live, its own out) through an edge into another hub under another label.
    const store = new InMemoryConeRecordStore();
    const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
    const fill = [entry(writerAt(1), [new NodeAdd('hub2', new Dot(writerAt(1), 1))]), entry(NEWCOMER, [new EdgeAdd({ from: `n-${NEWCOMER}`, to: 'hub1', label: 'other', dot: new Dot(NEWCOMER, 1) })])];
    for (let index = 1; index <= LISTED; index += 1) {
      fill.push(entry(writerAt(index), [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(writerAt(index), 2) })]));
    }
    for (const patch of fill) {
      expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
    }
    const root = await session.commit();
    // Its first edge from the populated `src` into the populated `hub2` under the populated `cites`, in the block it already holds.
    const join = await directoryPagesOf(store, root, entry(NEWCOMER, [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(NEWCOMER, 2) })]));
    expect(join.pages).toEqual(new Map([['in/hub2 edge', PAGES_AFTER_NEWCOMER], ['label/cites edge', PAGES_AFTER_NEWCOMER], ['out/src edge', PAGES_AFTER_NEWCOMER]]));
    // Control: the same writer's edge into hub2 from a fresh node under a fresh label rewrites only in/hub2 whole.
    const control = await directoryPagesOf(store, root, entry(NEWCOMER, [new EdgeAdd({ from: 'n-fresh', to: 'hub2', label: 'fresh', dot: new Dot(NEWCOMER, 2) })]));
    expect(control.pages).toEqual(new Map([['in/hub2 edge', PAGES_AFTER_NEWCOMER], ['label/fresh edge', 1], ['out/n-fresh edge', 1]]));
  });

  it('a listed writer entering a new block changes one page per directory, and a new chunk rewrites from its entry onward', async () => {
    const listed = await listedHub();
    const { root } = await directoryPagesOf(listed.store, listed.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    const block = await directoryPagesOf(listed.store, root, entry(NEWCOMER, [intoHub(NEWCOMER, BLOCK + 1)]));
    expect(block.pages).toEqual(new Map([['in/hub edge', 1], ['label/cites edge', 1], ['live edge', 1], [`out/n-${NEWCOMER} edge`, 1]]));
    const chunk = await directoryPagesOf(listed.store, block.root, entry(NEWCOMER, [intoHub(NEWCOMER, CHUNK + 1)]));
    expect(chunk.pages).toEqual(new Map([
      ['in/hub edge', PAGES_AFTER_NEWCOMER], ['label/cites edge', PAGES_AFTER_NEWCOMER], ['live edge', PAGES_AFTER_NEWCOMER], [`out/n-${NEWCOMER} edge`, 1],
    ]));
  });
});
