import { expect } from 'vitest';
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBranch from '../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import type SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import Patch from '../../src/domain/types/Patch.ts';
import type InMemoryConeRecordStore from './InMemoryConeRecordStore.ts';

/** The selection records under one root, by record key. */
export type SelectionPlane = Map<string, SelectionPlaneRecord>;

/** A record of the selection plane: a block, a directory bucket or branch. */
export type SelectionPlaneRecord = OrdinalBitmapBlock | SelectionDirectoryBucket | SelectionDirectoryBranch;

let shas = 0;

/** A patch of `writer` with a fresh SHA and Lamport tick. */
export function selectionEntry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

export const nodeAdd = (id: string, writer: string, counter: number): NodeAdd => new NodeAdd(id, new Dot(writer, counter));

export const edgeAdd = (from: string, to: string, label: string, dot: Dot): EdgeAdd => new EdgeAdd({ from, to, label, dot });

/** Folds each entry in its own session from `start` and returns the last root. */
export async function foldSelection(store: InMemoryConeRecordStore, entries: readonly PatchEntry[], start = ConeRoot.empty()): Promise<ConeRoot> {
  let root = start;
  for (const patch of entries) {
    const session = new ConeFoldSession({ store, root });
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
  }
  return root;
}

/** Every block and directory record under `root`. */
export function selectionPlane(store: InMemoryConeRecordStore, root: ConeRoot): SelectionPlane {
  return new Map(store.allRecords(root).flatMap((record) =>
    (isPlaneRecord(record) ? [[record.key().toString(), record] as const] : [])));
}

/** The keys at which two planes differ: a record only one holds, or a record they hold with other contents. */
export function planeDifferences(left: SelectionPlane, right: SelectionPlane): string[] {
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
  return keys.filter((key) => {
    const [mine, theirs] = [left.get(key), right.get(key)];
    if (mine instanceof OrdinalBitmapBlock) {
      return !(theirs instanceof OrdinalBitmapBlock && theirs.equals(mine));
    }
    if (mine instanceof SelectionDirectoryBucket) {
      return !(theirs instanceof SelectionDirectoryBucket && theirs.equals(mine));
    }
    return !(mine instanceof SelectionDirectoryBranch && theirs instanceof SelectionDirectoryBranch
      && theirs.counts.every((count, digit) => count === mine.countAt(digit)) && theirs.fork.path === mine.fork.path);
  });
}

/** True for a block, a directory bucket or branch. */
export function isPlaneRecord(record: ConeRecord): record is SelectionPlaneRecord {
  return record instanceof OrdinalBitmapBlock || record instanceof SelectionDirectoryBucket || record instanceof SelectionDirectoryBranch;
}

/** The members of every block of `index`, as `writer:counter`, sorted. */
export function indexMembers(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex): string[] {
  return store.allRecords(root).flatMap((record) => (record instanceof OrdinalBitmapBlock && record.index.equals(index)
    ? record.ordinals().map((ordinal) => ordinal.toString()) : [])).sort();
}
