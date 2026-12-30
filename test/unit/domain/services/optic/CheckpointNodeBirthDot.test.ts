import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import { readCheckpointNodeBirthDot } from '../../../../../src/domain/services/optic/CheckpointNodeBirthDot.ts';
import CheckpointTailPatchBinding, {
  type CheckpointTailPatchReader,
} from '../../../../../src/domain/services/optic/CheckpointTailPatchBinding.ts';
import CheckpointTailOpticSource from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';

class EmptySource extends CheckpointTailOpticSource {
  readonly graphName = 'birth-dot';
  readonly _codec = cborCodec;
  readonly _checkpointStore = new InMemoryCheckpointStore();
  readonly _indexStore = new MockIndexStorage();
  discoverWriters(): Promise<string[]> { return Promise.resolve([]); }
  _readCheckpointSha(): Promise<string | null> { return Promise.resolve(null); }
  _loadPatchChainFromSha(): Promise<[]> { return Promise.resolve([]); }
  _loadWriterPatches(): Promise<[]> { return Promise.resolve([]); }
  _validatePatchAgainstCheckpoint(): Promise<void> { return Promise.resolve(); }
}

const patch = (...ops: PatchOp[]): Patch => new Patch({ writer: 'A', lamport: 1, context: {}, ops });
const REMOVES_OTHER = [{ sha: 'bbbb0002', patch: patch(new NodeRemove('other', ['A:9'])) }];

function readBirthDot(
  reader: CheckpointTailPatchReader | null,
  overrides: Partial<Omit<Parameters<typeof readCheckpointNodeBirthDot>[0], 'source'>> = {},
): Promise<string | null> {
  const source = new EmptySource();
  if (reader !== null) { CheckpointTailPatchBinding.bind(source, reader); }
  return readCheckpointNodeBirthDot({
    source, nodeId: 'n', baseAlive: true, birth: new EventId(1, 'A', 'aaaa0001', 1), tailEntries: REMOVES_OTHER, ...overrides,
  });
}

describe('the dot of the latest checkpoint add of a node (#1648)', () => {
  const stored = patch(new NodeAdd('other', Dot.create('A', 9)), new NodeAdd('n', Dot.create('A', 2)));

  it('comes from the one patch that the birth event names', async () => {
    const asked: string[] = [];

    await expect(readBirthDot((sha) => { asked.push(sha); return Promise.resolve(stored); })).resolves.toBe('A:2');
    expect(asked).toEqual(['aaaa0001']);
  });

  it('is not read when the node is dead at the checkpoint, has no birth event, or the tail removes no dot', async () => {
    const unread: CheckpointTailPatchReader = () => Promise.reject(new TypeError('the read needs no patch'));

    await expect(readBirthDot(unread, { baseAlive: false })).resolves.toBeNull();
    await expect(readBirthDot(unread, { birth: null })).resolves.toBeNull();
    await expect(readBirthDot(unread, { tailEntries: [] })).resolves.toBeNull();
  });

  it('is unknown when the source has no patch reader or the patch cannot be read', async () => {
    await expect(readBirthDot(null)).resolves.toBeNull();
    await expect(readBirthDot(() => Promise.reject(new WarpError('retired', 'E_RETIRED')))).resolves.toBeNull();
  });

  it('does not hide an error that is not a domain refusal', async () => {
    await expect(readBirthDot(() => Promise.reject(new TypeError('defect')))).rejects.toThrow('defect');
  });
});
