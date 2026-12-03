import { describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import WriteOutcomeLedgerTree, { LedgerEntry, writerHexOf } from '../../../../src/infrastructure/adapters/WriteOutcomeLedgerTree.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const FIRST = 'aa'.repeat(16);
const SECOND = 'bb'.repeat(16);

function entryOf(sequence: number, attempt: string, oid: string): LedgerEntry {
  return new LedgerEntry({ sequence, attempt, writerHex: writerHexOf('alice'), oid });
}

describe('the write outcome ledger tree (#1074 decision A)', () => {
  it('writes again only the buckets a revision changed, not one it only read', async () => {
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
    const blob = await history.writeBlob(Uint8Array.of(1));
    const meta = await history.writeBlob(Uint8Array.of(2));
    const first = WriteOutcomeLedgerTree.empty(history);
    await first.add(entryOf(1, FIRST, blob));
    const root = await first.write(meta);
    const { tree } = await WriteOutcomeLedgerTree.read(history, root);
    expect(await tree.recordOf(FIRST)).toBe(blob);
    await tree.add(entryOf(2, SECOND, blob));
    const writeTree = vi.spyOn(history, 'writeTree');

    const next = await tree.write(meta);

    const written = writeTree.mock.calls.map(([entries]) => entries);
    expect(written.some((entries) => entries.some((line) => line.endsWith(`\t${FIRST}`)))).toBe(false);
    expect(written.some((entries) => entries.some((line) => line.endsWith(`\t${SECOND}`)))).toBe(true);
    const reread = (await WriteOutcomeLedgerTree.read(history, next)).tree;
    expect(await reread.recordOf(FIRST)).toBe(blob);
    expect((await reread.entries()).map(({ attempt }) => attempt)).toEqual([FIRST, SECOND]);
  });

  it('evicts the lowest sequence with its own record blob, whatever order the entries were added in', async () => {
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
    const tree = WriteOutcomeLedgerTree.empty(history);
    await tree.add(entryOf(3, 'cc'.repeat(16), 'c'.repeat(40)));
    await tree.add(entryOf(1, FIRST, 'a'.repeat(40)));
    await tree.add(entryOf(2, SECOND, 'b'.repeat(40)));

    expect(await tree.evictLowest()).toEqual(entryOf(1, FIRST, 'a'.repeat(40)));
    expect(await tree.evictLowest()).toEqual(entryOf(2, SECOND, 'b'.repeat(40)));
    expect(await tree.recordOf(FIRST)).toBeNull();
    expect(await tree.recordOf('cc'.repeat(16))).toBe('c'.repeat(40));
  });

  it('evicts nothing from a tree that holds no entry', async () => {
    const tree = WriteOutcomeLedgerTree.empty(new InMemoryGraphAdapter({ clock: { now: () => 1 } }));

    expect(await tree.evictLowest()).toBeNull();
  });

  it('refuses an entry name that is not sequence, attempt and writer', () => {
    expect(() => LedgerEntry.named('0000000000000001.short.61', 'f'.repeat(40))).toThrow(AdapterValidationError);
  });

  it('names an entry so that it reads back as the same entry', () => {
    const entry = entryOf(70, FIRST, 'f'.repeat(40));

    expect(LedgerEntry.named(entry.name, entry.oid)).toEqual(entry);
  });
});
