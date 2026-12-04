import { describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import WriterChainUnavailableError from '../../../../src/domain/errors/WriterChainUnavailableError.ts';
import GitWritePublicationHistoryAdapter, { type WriterChainHistory } from '../../../../src/infrastructure/adapters/GitWritePublicationHistoryAdapter.ts';
import type { LogNodesOptions, NodeInfo } from '../../../../src/ports/CommitPort.ts';

const TIP = 'a'.repeat(40);
const PREDECESSOR = 'b'.repeat(40);

function adapterOver(output: string): { readonly adapter: GitWritePublicationHistoryAdapter; readonly logNodes: ReturnType<typeof vi.fn> } {
  const logNodes = vi.fn((_options: LogNodesOptions) => Promise.resolve(output));
  const history: WriterChainHistory = {
    readRef: (ref) => Promise.resolve(ref === 'refs/x' ? TIP : null),
    getNodeInfo: (sha): Promise<NodeInfo> => Promise.resolve({ sha, message: 'm', author: 'a', date: 'd', parents: [] }),
    logNodes,
    isAncestor: (ancestor, descendant) => Promise.resolve(ancestor === PREDECESSOR && descendant === TIP),
  };
  return { adapter: new GitWritePublicationHistoryAdapter(history), logNodes };
}

describe('GitWritePublicationHistoryAdapter', () => {
  it('lists first parents back to the predecessor in one bounded log read', async () => {
    const { adapter, logNodes } = adapterOver(`${TIP}\n${'c'.repeat(64)}\n`);

    await expect(adapter.firstParentsSince({ tip: TIP, stopAt: PREDECESSOR, limit: 7 })).resolves.toEqual([TIP, 'c'.repeat(64)]);
    expect(logNodes).toHaveBeenCalledWith({ ref: TIP, stopAt: PREDECESSOR, firstParent: true, limit: 7, format: '%H' });
  });

  it('reads back to the root when the attempt had no predecessor, and an empty range as nothing', async () => {
    const { adapter, logNodes } = adapterOver('');

    await expect(adapter.firstParentsSince({ tip: TIP, stopAt: null, limit: 3 })).resolves.toEqual([]);
    expect(logNodes).toHaveBeenCalledWith({ ref: TIP, firstParent: true, limit: 3, format: '%H' });
  });

  it('refuses a listing line that is not a commit id', async () => {
    const { adapter } = adapterOver(`${TIP}\nnot-a-sha\n`);

    await expect(adapter.firstParentsSince({ tip: TIP, stopAt: PREDECESSOR, limit: 3 })).rejects.toBeInstanceOf(AdapterValidationError);
  });

  it('reads refs, commits and ancestry through the history it wraps', async () => {
    const { adapter } = adapterOver('');

    await expect(adapter.readRef('refs/x')).resolves.toBe(TIP);
    await expect(adapter.getNodeInfo(TIP)).resolves.toMatchObject({ sha: TIP });
    await expect(adapter.isAncestor(PREDECESSOR, TIP)).resolves.toBe(true);
    await expect(adapter.isAncestor(TIP, PREDECESSOR)).resolves.toBe(false);
  });

  it('passes a failure the host already typed through as it is (#1074 review F-39)', async () => {
    const missing = new PersistenceError('Missing Git object', PersistenceError.E_MISSING_OBJECT);
    const adapter = new GitWritePublicationHistoryAdapter({
      readRef: () => Promise.reject(missing), getNodeInfo: () => Promise.reject(missing),
      logNodes: () => Promise.reject(missing), isAncestor: () => Promise.reject(missing),
    });

    await expect(adapter.readRef('refs/x')).rejects.toBe(missing);
    await expect(adapter.getNodeInfo(TIP)).rejects.toBe(missing);
    await expect(adapter.isAncestor(PREDECESSOR, TIP)).rejects.toBe(missing);
    await expect(adapter.firstParentsSince({ tip: TIP, stopAt: null, limit: 1 })).rejects.toBe(missing);
  });

  it.each([
    ['an untyped host error', new Error('git exited 128'), 'git exited 128'],
    ['a thrown non-error', 'gone', 'gone'],
  ])('types %s as an unavailable writer chain, keeping it as the cause (#1074 review F-39)', async (_label, thrown, message) => {
    const adapter = new GitWritePublicationHistoryAdapter({
      readRef: () => Promise.reject(thrown), getNodeInfo: () => Promise.reject(thrown),
      logNodes: () => Promise.reject(thrown), isAncestor: () => Promise.reject(thrown),
    });

    for (const read of [() => adapter.readRef('refs/x'), () => adapter.getNodeInfo(TIP), () => adapter.isAncestor(PREDECESSOR, TIP), () => adapter.firstParentsSince({ tip: TIP, stopAt: null, limit: 1 })]) {
      const refused = await read().then(() => null, (error: unknown) => error);
      expect(refused).toBeInstanceOf(WriterChainUnavailableError);
      expect(refused).toMatchObject({ code: 'E_WRITER_CHAIN_UNAVAILABLE', cause: { message } });
    }
  });
});
