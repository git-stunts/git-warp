import { describe, expect, it, vi } from 'vitest';

import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import PatchPublicationConflictError from '../../../../src/domain/errors/PatchPublicationConflictError.ts';
import { Writer } from '../../../../src/domain/warp/Writer.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import type { AppendPatchRequest, PublishedPatch } from '../../../../src/ports/PatchJournalPort.ts';
import { createPatchBuilderMockPersistence, RecordingPatchJournal } from '../services/PatchBuilderTestHarness.ts';

/**
 * A writer without history, seen through the Writer entry points (#1434).
 *
 * A persistence port may answer a missing writer ref with null or with an empty string. Both
 * replies are the same fact, so each Writer step must treat them alike and as `createPatch` does.
 */

/** A journal that owns the writer ref and compares and sets it in one synchronous step. */
class RefOwningJournal extends RecordingPatchJournal {
  head: string | null = null;
  readonly #expectedArrivals: number;
  readonly #gate = Promise.withResolvers<void>();
  #arrivals = 0;

  /** Holds each publication until `expectedArrivals` of them have passed the commit pre-check. */
  constructor(persistence: object, expectedArrivals: number) {
    super(persistence);
    this.#expectedArrivals = expectedArrivals;
  }

  override async appendPatch(request: AppendPatchRequest): Promise<PublishedPatch> {
    this.#arrivals += 1;
    if (this.#arrivals === this.#expectedArrivals) {
      this.#gate.resolve();
    }
    await this.#gate.promise;
    if (this.head !== request.expectedHead) {
      throw new PatchPublicationConflictError();
    }
    this.sha = String(this.requests.length + 1).repeat(40);
    this.head = this.sha;
    return await super.appendPatch(request);
  }
}

function writerOver(missingReply: string | null, expectedArrivals = 1) {
  const persistence = createPatchBuilderMockPersistence();
  const journal = new RefOwningJournal(persistence, expectedArrivals);
  persistence.readRef.mockImplementation(async () => journal.head ?? missingReply);
  const writer = new Writer({
    persistence,
    graphName: 'events',
    writerId: 'alice',
    versionVector: VersionVector.empty(),
    getCurrentState: vi.fn().mockReturnValue(null),
    patchJournal: journal,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
  });
  return { persistence, journal, writer };
}

describe.each([
  { label: 'a null reply', reply: null },
  { label: 'an empty reply', reply: '' },
])('Writer without history: $label', ({ reply }) => {
  it('commits the first patch onto no parent and reads no commit', async () => {
    const { persistence, journal, writer } = writerOver(reply);

    const sha = await writer.commitPatch((patch) => { patch.addNode('node:a'); });

    expect(sha).toBe(journal.head);
    expect(journal.requests).toHaveLength(1);
    expect(journal.requests[0]).toMatchObject({ expectedHead: null, parent: null, patch: { lamport: 1 } });
    expect(persistence.showNode).not.toHaveBeenCalled();
    expect(persistence.getNodeInfo).not.toHaveBeenCalled();
  });

  it('reports no head', async () => {
    await expect(writerOver(reply).writer.head()).resolves.toBeNull();
  });

  it('lets one of two concurrent first commits win', async () => {
    const { journal, writer } = writerOver(reply, 2);
    const first = await writer.beginPatch();
    const second = await writer.beginPatch();
    first.addNode('node:a');
    second.addNode('node:b');

    const results = await Promise.allSettled([first.commit(), second.commit()]);

    expect(results.filter((result) => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: journal.head }]);
    expect(results.filter((result) => result.status === 'rejected')).toMatchObject([{
      reason: {
        code: 'WRITER_REF_ADVANCED',
        cause: { code: 'WRITER_CAS_CONFLICT', expectedSha: null, actualSha: journal.head },
      },
    }]);
  });

  it('refuses a later second first commit before it reaches the journal', async () => {
    const { journal, writer } = writerOver(reply);
    const first = await writer.beginPatch();
    const second = await writer.beginPatch();
    first.addNode('node:a');
    second.addNode('node:b');

    await first.commit();

    await expect(second.commit()).rejects.toMatchObject({ code: 'WRITER_REF_ADVANCED' });
    expect(journal.requests).toHaveLength(1);
  });
});
