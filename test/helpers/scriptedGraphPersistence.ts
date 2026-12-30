import { vi } from 'vitest';
import WarpStream from '../../src/domain/stream/WarpStream.ts';
import type { CommitLogChunk } from '../../src/ports/CommitPort.ts';
import listedRefTargets from './listedRefTargets.ts';

/**
 * A persistence double that a test scripts read by read. Every method is a mock; only the
 * reads that every runtime open makes have an answer.
 *
 * Two methods follow the scripted reads, so that a test scripts a ref once. `readRefTargets`
 * answers what the scripted `listRefs` and `readRef` answer (#1228). `compareAndSwapRef`
 * swaps when the scripted `readRef` answers the expected id, and then makes `readRef` answer
 * the new id.
 */
export default function scriptedGraphPersistence() {
  const persistence = {
    readRef: vi.fn(),
    showNode: vi.fn(),
    writeBlob: vi.fn(),
    writeTree: vi.fn(),
    readBlob: vi.fn(),
    readTree: vi.fn().mockResolvedValue({}),
    readTreeOids: vi.fn(),
    deleteRef: vi.fn().mockResolvedValue(undefined),
    logNodes: vi.fn().mockResolvedValue(''),
    logNodesStream: vi.fn().mockResolvedValue(WarpStream.from<CommitLogChunk>({ [Symbol.asyncIterator]: async function* () { /* empty */ } })),
    countNodes: vi.fn().mockResolvedValue(0),
    nodeExists: vi.fn().mockResolvedValue(true),
    writerHistoryCut: vi.fn().mockResolvedValue(null),
    getCommitTree: vi.fn().mockResolvedValue('4b825dc642cb6eb9a060e54bf8d69288fbee4904'),
    commitNode: vi.fn(),
    commitNodeWithTree: vi.fn(),
    updateRef: vi.fn(),
    listRefs: vi.fn().mockResolvedValue([]),
    readRefTargets: vi.fn(),
    getNodeInfos: vi.fn(),
    getNodeInfo: vi.fn(),
    ping: vi.fn().mockResolvedValue({ ok: true, latencyMs: 1 }),
    configGet: vi.fn().mockResolvedValue(null),
    configSet: vi.fn().mockResolvedValue(undefined),
    compareAndSwapRef: vi.fn(),
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  };
  persistence.readRefTargets.mockImplementation(
    async (prefix: string) => await listedRefTargets(persistence, prefix),
  );
  persistence.compareAndSwapRef.mockImplementation(async (ref: string, newOid: string, expectedOid: string | null) => {
    const actualOid = await persistence.readRef(ref);
    if (actualOid !== expectedOid) {
      throw new Error(`CAS mismatch for ${ref}`);
    }
    persistence.readRef.mockResolvedValue(newOid);
  });
  return persistence;
}
