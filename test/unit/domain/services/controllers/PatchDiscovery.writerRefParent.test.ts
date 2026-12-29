import { describe, expect, it } from 'vitest';

import {
  PatchDiscovery,
  type PatchDiscoveryHost,
} from '../../../../../src/domain/services/controllers/PatchDiscovery.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import { buildWriterRef } from '../../../../../src/domain/utils/RefLayout.ts';
import CommitMessageCodecPort, {
  createGitCasPatchStorage,
  type AnchorCommitMessage,
  type CheckpointCommitMessage,
  type CommitMessageKind,
  type PatchCommitMessage,
} from '../../../../../src/ports/CommitMessageCodecPort.ts';
import { createMockPersistence, type MockPersistence } from '../../../../helpers/mockPorts.ts';

/**
 * Parent selection contract for a writer ref (#1434).
 *
 * `nextLamportFor` answers two things from one writer ref read: the parent the
 * next patch commits onto, and the Lamport tick that patch carries. A writer
 * with no history has one representation in that answer, a null parent,
 * whether the persistence replies null or an empty string. A ref that names a
 * commit keeps that commit as the parent, and the Lamport floor never moves.
 */

const GRAPH = 'think';
const WRITER = 'writer-a';
const WRITER_REF = buildWriterRef(GRAPH, WRITER);
const TIP_SHA = 'a'.repeat(40);
const TIP_LAMPORT = 7;
const PATCH_PREFIX = 'patch:';
const UNIMPLEMENTED = 'not implemented in this test double';

/** Codec double for `patch:<lamport>` messages; any other message is a checkpoint. */
class TickCodec extends CommitMessageCodecPort {
  detectKind(message: string): CommitMessageKind | null {
    return message.startsWith(PATCH_PREFIX) ? 'patch' : 'checkpoint';
  }

  decodePatch(message: string): PatchCommitMessage {
    return {
      kind: 'patch',
      graph: GRAPH,
      writer: WRITER,
      lamport: Number(message.slice(PATCH_PREFIX.length)),
      schema: 2,
      patchHandle: new AssetHandle('asset-tip'),
      storage: createGitCasPatchStorage({ encrypted: false }),
    };
  }

  encodePatch(_message: PatchCommitMessage): string {
    throw new Error(UNIMPLEMENTED);
  }

  encodeCheckpoint(_message: CheckpointCommitMessage): string {
    throw new Error(UNIMPLEMENTED);
  }

  decodeCheckpoint(_message: string): CheckpointCommitMessage {
    throw new Error(UNIMPLEMENTED);
  }

  encodeAnchor(_message: AnchorCommitMessage): string {
    throw new Error(UNIMPLEMENTED);
  }

  decodeAnchor(_message: string): AnchorCommitMessage {
    throw new Error(UNIMPLEMENTED);
  }
}

/** A persistence double whose writer ref read answers `reply`. */
function persistenceReplying(reply: string | null): MockPersistence {
  const persistence = createMockPersistence();
  persistence.readRef.mockResolvedValue(reply);
  return persistence;
}

function discoveryOver(persistence: MockPersistence, maxObservedLamport: number): PatchDiscovery {
  const host: PatchDiscoveryHost = {
    _graphName: GRAPH,
    _persistence: persistence,
    _maxObservedLamport: maxObservedLamport,
    _logger: null,
    _patchJournal: null,
    _commitMessageCodec: new TickCodec(),
  };
  return new PatchDiscovery(host);
}

describe('PatchDiscovery parent selection for a writer ref', () => {
  describe.each([
    { label: 'a null reply', reply: null },
    { label: 'an empty reply', reply: '' },
  ])('missing writer history: $label', ({ reply }) => {
    it('selects a null parent one tick above the observed Lamport floor', async () => {
      const persistence = persistenceReplying(reply);

      const next = await discoveryOver(persistence, 5).nextLamportFor(WRITER_REF);

      expect(next).toEqual({ lamport: 6, parentSha: null });
      expect(persistence.readRef).toHaveBeenCalledWith(WRITER_REF);
    });

    it('starts a writer with no observed floor at tick one', async () => {
      const next = await discoveryOver(persistenceReplying(reply), 0).nextLamportFor(WRITER_REF);

      expect(next).toEqual({ lamport: 1, parentSha: null });
    });

    it('reads no commit, because there is no parent to read', async () => {
      const persistence = persistenceReplying(reply);

      await discoveryOver(persistence, 5).nextLamportFor(WRITER_REF);

      expect(persistence.showNode).not.toHaveBeenCalled();
    });

    it('lists no patch and no tick for the writer', async () => {
      const persistence = persistenceReplying(reply);
      persistence.listRefs.mockResolvedValue([WRITER_REF]);
      const discovery = discoveryOver(persistence, 0);

      expect(await discovery.loadWriterPatches(WRITER)).toEqual([]);
      expect((await discovery.discoverTicks()).perWriter.get(WRITER)).toEqual({ ticks: [], tipSha: null, tickShas: {} });
    });
  });

  it('answers an empty reply exactly as it answers a null reply', async () => {
    const fromNull = await discoveryOver(persistenceReplying(null), 5).nextLamportFor(WRITER_REF);
    const fromEmpty = await discoveryOver(persistenceReplying(''), 5).nextLamportFor(WRITER_REF);

    expect(fromEmpty).toEqual(fromNull);
  });

  describe('existing writer history: a nonempty ref', () => {
    it('keeps the ref target as the parent and continues from the tip tick', async () => {
      const persistence = persistenceReplying(TIP_SHA);
      persistence.showNode.mockResolvedValue(`${PATCH_PREFIX}${TIP_LAMPORT}`);

      const next = await discoveryOver(persistence, 3).nextLamportFor(WRITER_REF);

      expect(next).toEqual({ lamport: TIP_LAMPORT + 1, parentSha: TIP_SHA });
      expect(persistence.showNode).toHaveBeenCalledExactlyOnceWith(TIP_SHA);
    });

    it('keeps the observed Lamport floor when it is above the tip tick', async () => {
      const persistence = persistenceReplying(TIP_SHA);
      persistence.showNode.mockResolvedValue(`${PATCH_PREFIX}${TIP_LAMPORT}`);

      const next = await discoveryOver(persistence, 12).nextLamportFor(WRITER_REF);

      expect(next).toEqual({ lamport: 13, parentSha: TIP_SHA });
    });

    it('keeps a non-patch tip as the parent and takes the tick from the floor alone', async () => {
      const persistence = persistenceReplying(TIP_SHA);
      persistence.showNode.mockResolvedValue('checkpoint');

      const next = await discoveryOver(persistence, 4).nextLamportFor(WRITER_REF);

      expect(next).toEqual({ lamport: 5, parentSha: TIP_SHA });
    });
  });
});
