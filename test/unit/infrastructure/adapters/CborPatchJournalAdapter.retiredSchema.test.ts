import { describe, expect, it, vi } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import SchemaUnsupportedError from '../../../../src/domain/errors/SchemaUnsupportedError.ts';
import requireReplayablePatch from '../../../../src/domain/services/requireReplayablePatch.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import { CborPatchJournalAdapter } from '../../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import SchemaTrailerCodec from '../../../helpers/SchemaTrailerCodec.ts';

/** Every read of the patch journal refuses a retired patch before it opens a payload (#1433). */

const GRAPH = 'events';
const WRITER = 'alice';

/** A chain with one patch for each schema, oldest first, and a journal that counts payload reads. */
async function chainOf(schemas: readonly number[]) {
  const history = new InMemoryGraphAdapter();
  const assets = new InMemoryBlobStorageAdapter();
  const cas = new InMemoryGitCasFacade({ history, storage: assets });
  const journalWith = (commitMessageCodec: typeof DEFAULT_COMMIT_MESSAGE_CODEC): CborPatchJournalAdapter =>
    new CborPatchJournalAdapter({ assetStorage: assets, cas, codec: new CborCodec(), commitReader: history, commitMessageCodec, graph: GRAPH });
  const commits: string[] = [];
  for (const [index, schema] of schemas.entries()) {
    const lamport = index + 1;
    const parent = commits.at(-1) ?? null;
    const { sha } = await journalWith(new SchemaTrailerCodec(schema)).appendPatch({
      patch: new Patch({ writer: WRITER, lamport, context: {}, ops: [new NodeAdd(`n${String(lamport)}`, new Dot(WRITER, lamport))] }),
      graph: GRAPH, writer: WRITER, targetRef: `refs/warp/${GRAPH}/writers/${WRITER}`, expectedHead: parent, parent, attachments: [],
    });
    commits.push(sha);
  }
  const tip = commits.at(-1) ?? '';
  return { journal: journalWith(DEFAULT_COMMIT_MESSAGE_CODEC), history, tip, payloads: vi.spyOn(assets, 'open') };
}

async function lamportsUntilRefusal(entries: AsyncIterable<{ readonly patch: Patch }>): Promise<readonly number[]> {
  const lamports: number[] = [];
  const reading = (async () => {
    for await (const { patch } of entries) { lamports.push(patch.lamport); }
  })();
  await expect(reading).rejects.toBeInstanceOf(SchemaUnsupportedError);
  return lamports;
}

describe('CborPatchJournalAdapter over a retired patch', () => {
  it('refuses to read the patch, and opens no payload', async () => {
    const { journal, history, tip, payloads } = await chainOf([1]);
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch((await history.getNodeInfo(tip)).message);
    await expect(journal.readPatch(message)).rejects.toMatchObject({
      code: 'E_SCHEMA_UNSUPPORTED', context: { graph: GRAPH, writer: WRITER, lamport: 1, schema: 1 },
    });
    expect(payloads).not.toHaveBeenCalled();
  });

  it.each(['scanPatchRange', 'scanRecoveryRange'] as const)('yields no patch of the range from %s', async (scan) => {
    const { journal, tip, payloads } = await chainOf([2, 1, 2]);
    const entries = scan === 'scanPatchRange' ? journal.scanPatchRange(WRITER, null, tip) : journal.scanRecoveryRange(WRITER, tip);
    expect(await lamportsUntilRefusal(entries)).toEqual([]);
    expect(payloads).not.toHaveBeenCalled();
  });

  it('stops a newest-first scan where it reaches the patch', async () => {
    const { journal, tip, payloads } = await chainOf([2, 1, 2]);
    expect(await lamportsUntilRefusal(journal.scanPatchHistory(WRITER, tip))).toEqual([3]);
    expect(payloads).toHaveBeenCalledTimes(1);
  });

  it('reads a range that ends above the patch', async () => {
    const { journal, history, tip } = await chainOf([1, 2]);
    const [parent = ''] = (await history.getNodeInfo(tip)).parents;
    const entries = await journal.scanPatchRange(WRITER, parent, tip).collect();
    expect(entries.map(({ patch }) => patch.lamport)).toEqual([2]);
  });
});

describe('requireReplayablePatch', () => {
  it.each([2, 3])('admits schema %i', (schema) => {
    expect(() => { requireReplayablePatch({ schema, graph: GRAPH, writer: WRITER, lamport: 7 }); }).not.toThrow();
  });

  it('names the patch that it refuses', () => {
    expect(() => { requireReplayablePatch({ schema: 1, graph: GRAPH, writer: WRITER, lamport: 7 }); })
      .toThrow('Cannot replay retired patch history: patch 7 of writer alice has schema 1, which this release does not read.');
  });
});
