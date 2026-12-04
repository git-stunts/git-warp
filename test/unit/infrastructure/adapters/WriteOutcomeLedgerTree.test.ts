import { describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import WriteOutcomeLedgerEntry from '../../../../src/infrastructure/adapters/WriteOutcomeLedgerEntry.ts';
import WriteOutcomeLedgerTree from '../../../../src/infrastructure/adapters/WriteOutcomeLedgerTree.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const FIRST = 'aa'.repeat(16);
const SECOND = 'bb'.repeat(16);
const REF = 'refs/warp-local/g/write-outcomes';

function entryOf(sequence: number, attempt: string, oid: string, bytes = 1): WriteOutcomeLedgerEntry {
  return new WriteOutcomeLedgerEntry({ sequence, attempt, writerHex: WriteOutcomeLedgerEntry.writerHexOf('alice'), bytes, oid });
}

describe('the write outcome ledger tree (#1074 decision A)', () => {
  it('writes again only the bucket a revision changed, not one it only read', async () => {
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
    const blob = await history.writeBlob(Uint8Array.of(1));
    const first = WriteOutcomeLedgerTree.empty();
    first.add(entryOf(1, FIRST, blob));
    const tree = await WriteOutcomeLedgerTree.read(history, await first.write(history), REF);
    expect(tree.recordOf(FIRST)?.oid).toBe(blob);
    tree.add(entryOf(65, SECOND, blob));
    const writeTree = vi.spyOn(history, 'writeTree');

    const next = await tree.write(history);

    const written = writeTree.mock.calls.map(([entries]) => entries);
    expect(written.some((entries) => entries.some((line) => line.includes(`.${FIRST}.`)))).toBe(false);
    expect(written.some((entries) => entries.some((line) => line.includes(`.${SECOND}.`)))).toBe(true);
    const reread = await WriteOutcomeLedgerTree.read(history, next, REF);
    expect(reread.entries().map(({ attempt }) => attempt)).toEqual([FIRST, SECOND]);
  });

  it('evicts the lowest sequence, whatever order the entries were added in', () => {
    const tree = WriteOutcomeLedgerTree.empty();
    tree.add(entryOf(3, 'cc'.repeat(16), 'c'.repeat(40)));
    tree.add(entryOf(1, FIRST, 'a'.repeat(40)));
    tree.add(entryOf(2, SECOND, 'b'.repeat(40)));

    expect(tree.evictLowest()).toEqual(entryOf(1, FIRST, 'a'.repeat(40)));
    expect(tree.evictLowest()).toEqual(entryOf(2, SECOND, 'b'.repeat(40)));
    expect(tree.recordOf(FIRST)).toBeNull();
    expect(tree.recordOf('cc'.repeat(16))?.oid).toBe('c'.repeat(40));
  });

  it('evicts nothing from a tree that holds no entry, and counts nothing in it', () => {
    const tree = WriteOutcomeLedgerTree.empty();

    expect(tree.evictLowest()).toBeNull();
    expect(tree.counters).toEqual({ last: 0, records: 0, bytes: 0, evicted: 0 });
  });

  it('derives its counters from its entries: held sequences are the contiguous latest ones', () => {
    const tree = WriteOutcomeLedgerTree.empty();
    for (const sequence of [5, 6, 7]) {
      tree.add(entryOf(sequence, sequence.toString(16).padStart(32, '0'), 'f'.repeat(40), 10 * sequence));
    }

    expect(tree.counters).toEqual({ last: 7, records: 3, bytes: 180, evicted: 4 });
  });

  it('gives a copy that a change to the original does not reach', () => {
    const tree = WriteOutcomeLedgerTree.empty();
    tree.add(entryOf(1, FIRST, 'a'.repeat(40)));
    const copy = tree.copy();

    tree.add(entryOf(2, SECOND, 'b'.repeat(40)));

    expect(copy.entries().map(({ attempt }) => attempt)).toEqual([FIRST]);
  });

  it('refuses an entry name that is not sequence, attempt, size and writer', () => {
    expect(() => WriteOutcomeLedgerEntry.named('0000000000000001.short.1.61', 'f'.repeat(40))).toThrow(AdapterValidationError);
  });

  it('names an entry so that it reads back as the same entry', () => {
    const entry = entryOf(70, FIRST, 'f'.repeat(40), 5 * 1024 * 1024);

    expect(WriteOutcomeLedgerEntry.named(entry.name, entry.oid)).toEqual(entry);
  });
});
