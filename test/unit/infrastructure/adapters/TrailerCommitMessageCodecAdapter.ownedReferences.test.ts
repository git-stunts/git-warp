/**
 * #1310 (ruling issuecomment-7420032234): a checkpoint commit marks a
 * checkpoint whose state holds owned graph reference facts with the
 * `eg-owned-references: held` trailer, written in the same commit as the
 * checkpoint. A checkpoint without owned facts has no such trailer, so its
 * message is unchanged. A trailer with any other value is refused.
 */

import { describe, expect, it } from 'vitest';
import BundleHandle from '../../../../src/domain/storage/BundleHandle.ts';
import { TrailerCommitMessageCodecAdapter, TRAILER_KEYS } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CHECKPOINT_STORAGE_FORMAT, type CheckpointCommitMessage } from '../../../../src/ports/CommitMessageCodecPort.ts';

const codec = new TrailerCommitMessageCodecAdapter();
const CHECKPOINT: CheckpointCommitMessage = {
  kind: 'checkpoint',
  graph: 'events',
  stateHash: 'b'.repeat(64),
  schema: 5,
  checkpointVersion: CHECKPOINT_STORAGE_FORMAT,
  bundleHandle: new BundleHandle('bundle:checkpoint'),
};

describe('checkpoint owned-references trailer (#1310)', () => {
  it('writes and reads the trailer of a checkpoint that holds owned facts', () => {
    const message = codec.encodeCheckpoint({ ...CHECKPOINT, ownedReferences: 'held' });

    expect(TRAILER_KEYS.ownedReferences).toBe('eg-owned-references');
    expect(message).toContain('eg-owned-references: held');
    expect(codec.decodeCheckpoint(message).ownedReferences).toBe('held');
  });

  it('writes no trailer for a checkpoint without owned facts and reads it as unmarked', () => {
    const message = codec.encodeCheckpoint(CHECKPOINT);

    expect(message).not.toContain('eg-owned-references');
    expect(codec.decodeCheckpoint(message)).not.toHaveProperty('ownedReferences');
  });

  it('refuses a trailer with another value', () => {
    const message = codec.encodeCheckpoint({ ...CHECKPOINT, ownedReferences: 'held' }).replace('eg-owned-references: held', 'eg-owned-references: none');

    expect(() => codec.decodeCheckpoint(message)).toThrow(expect.objectContaining({ code: 'E_MESSAGE_CODEC' }));
  });
});
