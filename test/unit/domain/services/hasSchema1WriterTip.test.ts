import { assert, describe, expect, it, vi } from 'vitest';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import hasSchema1WriterTip from '../../../../src/domain/services/hasSchema1WriterTip.ts';
import { buildCheckpointRef, buildWriterRef, buildWritersPrefix } from '../../../../src/domain/utils/RefLayout.ts';
import type { CommitMessageKind } from '../../../../src/ports/CommitMessageCodecPort.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import listedRefTargets from '../../../helpers/listedRefTargets.ts';
import { createMockLogger } from '../../../helpers/mockPorts.ts';
import perWriterSchema1Scan from '../../../helpers/PerWriterSchema1Scan.ts';

/**
 * `hasSchema1WriterTip` answers whether a writer tip of a graph is a schema 1 patch, with one
 * ref listing and one batched commit read (#1228). It replaces a loop that read each writer
 * ref and each tip commit by itself, so every rule of that loop is a rule here: the order of
 * the writers, where the scan stops, and which error an unreadable tip raises.
 */

const GRAPH = 'events';
const MISSING_COMMIT = 'f'.repeat(40);
const CURRENT_PATCH = 'patch 2';
const RETIRED_PATCH = 'patch 1';
const UNDECODABLE_PATCH = 'patch none';
const ANCHOR = 'anchor';

class TipDecodingError extends WarpError {
  constructor(message: string) {
    super(`Cannot decode the patch message "${message}"`, 'E_TEST_TIP_DECODING');
  }
}

/**
 * A codec that reads the first line of a message: the word "patch" and a schema number name a
 * patch. It records the first line of each message it decodes.
 */
class WordCodec {
  readonly decoded: string[] = [];

  detectKind(message: string): CommitMessageKind | null {
    const subject = subjectOf(message);
    if (subject.startsWith('patch ')) {
      return 'patch';
    }
    return subject === ANCHOR ? 'anchor' : null;
  }

  decodePatch(message: string): Readonly<{ schema: number }> {
    const subject = subjectOf(message);
    this.decoded.push(subject);
    const schema = Number(subject.slice('patch '.length));
    if (!Number.isInteger(schema)) {
      throw new TipDecodingError(subject);
    }
    return { schema };
  }
}

function subjectOf(message: string): string {
  const [subject = ''] = message.split('\n');
  return subject;
}

/** One writer and the first line of the commit message at its tip. */
type Tip = readonly [writer: string, subject: string];

/** A history whose writers of {@link GRAPH} have one new commit each at their tips; the writer id makes each commit distinct. */
async function historyOf(tips: readonly Tip[]): Promise<{ history: InMemoryGraphAdapter; shas: string[] }> {
  const history = new InMemoryGraphAdapter();
  const shas: string[] = [];
  for (const [writer, subject] of tips) {
    const sha = await history.commitNode({ message: `${subject}\n\n${writer}` });
    shas.push(sha);
    await history.updateRef(buildWriterRef(GRAPH, writer), sha);
  }
  return { history, shas };
}

function scanOf(history: InMemoryGraphAdapter, codec = new WordCodec(), logger = createMockLogger()) {
  return { persistence: history, graphName: GRAPH, commitMessageCodec: codec, logger };
}

/** What a scan answered: its answer, or the error it raised. */
async function outcomeOf(scan: () => Promise<boolean>): Promise<boolean | Error> {
  try {
    return await scan();
  } catch (error) {
    assert(error instanceof Error, 'a scan raises an Error');
    return error;
  }
}

describe('hasSchema1WriterTip', () => {
  it('answers false for a graph with no writers, and reads no commit', async () => {
    const { history } = await historyOf([]);
    const batch = vi.spyOn(history, 'getNodeInfos');
    const single = vi.spyOn(history, 'getNodeInfo');

    await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(false);
    expect(batch).not.toHaveBeenCalled();
    expect(single).not.toHaveBeenCalled();
  });

  it('answers true when a writer tip is a schema 1 patch', async () => {
    const { history } = await historyOf([['alice', CURRENT_PATCH], ['bob', RETIRED_PATCH]]);

    await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(true);
  });

  it('answers false when no tip is a schema 1 patch', async () => {
    const { history } = await historyOf([['alice', CURRENT_PATCH], ['bob', ANCHOR], ['carol', 'a note']]);

    await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(false);
  });

  it('reads the tips with one listing of the writers prefix, and no ref by itself', async () => {
    const { history } = await historyOf([['alice', CURRENT_PATCH], ['bob', CURRENT_PATCH]]);
    const listing = vi.spyOn(history, 'readRefTargets');
    const names = vi.spyOn(history, 'listRefs');
    const ref = vi.spyOn(history, 'readRef');

    await hasSchema1WriterTip(scanOf(history));

    expect(listing).toHaveBeenCalledExactlyOnceWith(buildWritersPrefix(GRAPH));
    expect(names).not.toHaveBeenCalled();
    expect(ref).not.toHaveBeenCalled();
  });

  it('reads every tip commit with one batched read in sorted writer id order, and no commit by itself', async () => {
    const { history, shas } = await historyOf([['zed', CURRENT_PATCH], ['alice', CURRENT_PATCH], ['mallory', ANCHOR]]);
    const [zed, alice, mallory] = shas;
    const batch = vi.spyOn(history, 'getNodeInfos');
    const single = vi.spyOn(history, 'getNodeInfo');

    await hasSchema1WriterTip(scanOf(history));

    expect(batch).toHaveBeenCalledExactlyOnceWith([alice, mallory, zed]);
    // The in-memory batch answers through `getNodeInfo`, so a read by the scan itself would be a fourth call.
    expect(single).toHaveBeenCalledTimes(3);
  });

  it('leaves out a ref that is not a writer ref of the graph', async () => {
    const { history } = await historyOf([['alice', CURRENT_PATCH]]);
    const retired = await history.commitNode({ message: RETIRED_PATCH });
    await history.updateRef(buildWriterRef('events-archive', 'bob'), retired);
    await history.updateRef(buildCheckpointRef(GRAPH), retired);
    await history.updateRef(`${buildWritersPrefix(GRAPH)}nested/deep`, retired);

    await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(false);
  });

  it('leaves out a writer whose ref answers no target, as the per-writer scan does', async () => {
    const { history } = await historyOf([['alice', RETIRED_PATCH], ['bob', CURRENT_PATCH]]);
    // Alice's ref is listed, and then it answers no target: a ref that was removed after the listing.
    const persistence = {
      listRefs: async (prefix: string): Promise<string[]> => await history.listRefs(prefix),
      readRef: async (ref: string): Promise<string | null> => (
        ref === buildWriterRef(GRAPH, 'alice') ? null : await history.readRef(ref)
      ),
      readRefTargets: async (prefix: string): Promise<ReadonlyMap<string, string>> => (
        await listedRefTargets(persistence, prefix)
      ),
      getNodeInfo: async (sha: string) => await history.getNodeInfo(sha),
      getNodeInfos: async (shas: readonly string[]) => await history.getNodeInfos(shas),
    };
    const scan = { persistence, graphName: GRAPH, commitMessageCodec: new WordCodec(), logger: createMockLogger() };

    await expect(hasSchema1WriterTip(scan)).resolves.toBe(false);
    await expect(perWriterSchema1Scan(persistence, GRAPH, new WordCodec())).resolves.toBe(false);
  });

  it('stops at the first schema 1 patch in writer id order', async () => {
    const { history } = await historyOf([['carol', UNDECODABLE_PATCH], ['bob', RETIRED_PATCH], ['alice', CURRENT_PATCH]]);
    const codec = new WordCodec();

    await expect(hasSchema1WriterTip(scanOf(history, codec))).resolves.toBe(true);
    expect(codec.decoded).toEqual([CURRENT_PATCH, RETIRED_PATCH]);
  });

  it('raises the decoding error of the first tip that names itself a patch and does not decode', async () => {
    const { history } = await historyOf([['alice', UNDECODABLE_PATCH], ['bob', RETIRED_PATCH]]);

    await expect(hasSchema1WriterTip(scanOf(history))).rejects.toBeInstanceOf(TipDecodingError);
  });

  it('writes no warning when the batched read answers', async () => {
    const { history } = await historyOf([['alice', CURRENT_PATCH]]);
    const logger = createMockLogger();

    await hasSchema1WriterTip(scanOf(history, new WordCodec(), logger));

    expect(logger.warn).not.toHaveBeenCalled();
  });

  describe('when the batched read fails', () => {
    it('reads tip by tip in sorted writer id order, answers the same, and writes one warning', async () => {
      const { history, shas } = await historyOf([['zed', RETIRED_PATCH], ['alice', CURRENT_PATCH]]);
      const [zed, alice] = shas;
      vi.spyOn(history, 'getNodeInfos').mockRejectedValue(new PersistenceError('fatal: bad object', PersistenceError.E_MISSING_OBJECT));
      const single = vi.spyOn(history, 'getNodeInfo');
      const logger = createMockLogger();

      await expect(hasSchema1WriterTip(scanOf(history, new WordCodec(), logger))).resolves.toBe(true);

      expect(single.mock.calls).toEqual([[alice], [zed]]);
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'batched tip read unavailable; reading tip by tip',
        { graphName: GRAPH, tips: 2, error: 'fatal: bad object' },
      );
    });

    it('raises the error of the first unreadable tip, as the read of that tip by itself does', async () => {
      const { history } = await historyOf([['alice', CURRENT_PATCH], ['carol', RETIRED_PATCH]]);
      await history.updateRef(buildWriterRef(GRAPH, 'bob'), MISSING_COMMIT);
      const codec = new WordCodec();

      const outcome = await outcomeOf(async () => await hasSchema1WriterTip(scanOf(history, codec)));

      expect(outcome).toBeInstanceOf(PersistenceError);
      expect(outcome).toMatchObject({ message: `Commit not found: ${MISSING_COMMIT}`, code: PersistenceError.E_MISSING_OBJECT });
      await expect(history.getNodeInfo(MISSING_COMMIT)).rejects.toMatchObject({ message: `Commit not found: ${MISSING_COMMIT}` });
      expect(codec.decoded).toEqual([CURRENT_PATCH]);
    });

    it('answers true at a schema 1 patch that comes before an unreadable tip', async () => {
      const { history } = await historyOf([['alice', RETIRED_PATCH]]);
      await history.updateRef(buildWriterRef(GRAPH, 'bob'), MISSING_COMMIT);

      await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(true);
    });

    it('reports a failure that is not an Error by its text', async () => {
      const { history } = await historyOf([['alice', CURRENT_PATCH]]);
      vi.spyOn(history, 'getNodeInfos').mockRejectedValue('offline');
      const logger = createMockLogger();

      await expect(hasSchema1WriterTip(scanOf(history, new WordCodec(), logger))).resolves.toBe(false);

      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'batched tip read unavailable; reading tip by tip',
        { graphName: GRAPH, tips: 1, error: 'offline' },
      );
    });

    it('needs no logger', async () => {
      const { history } = await historyOf([['alice', RETIRED_PATCH]]);
      vi.spyOn(history, 'getNodeInfos').mockRejectedValue(new PersistenceError('fatal: bad object', PersistenceError.E_MISSING_OBJECT));

      await expect(hasSchema1WriterTip({ ...scanOf(history), logger: null })).resolves.toBe(true);
    });
  });

  it('reads a tip that the batched read left out by itself', async () => {
    const { history, shas } = await historyOf([['alice', CURRENT_PATCH], ['bob', RETIRED_PATCH]]);
    const [alice = '', bob = ''] = shas;
    const aliceInfo = await history.getNodeInfo(alice);
    vi.spyOn(history, 'getNodeInfos').mockResolvedValue(new Map([[alice, aliceInfo]]));
    const single = vi.spyOn(history, 'getNodeInfo');

    await expect(hasSchema1WriterTip(scanOf(history))).resolves.toBe(true);

    expect(single.mock.calls).toEqual([[bob]]);
  });

  describe('against the per-writer scan it replaces', () => {
    const cases: readonly (readonly [name: string, tips: readonly Tip[], missing: readonly string[]])[] = [
      ['no writers', [], []],
      ['patches of the current schema only', [['alice', CURRENT_PATCH], ['bob', CURRENT_PATCH]], []],
      ['a schema 1 patch at the last writer', [['alice', CURRENT_PATCH], ['bob', ANCHOR], ['zed', RETIRED_PATCH]], []],
      ['a schema 1 patch at the first writer', [['alice', RETIRED_PATCH], ['bob', UNDECODABLE_PATCH]], []],
      ['an undecodable patch before a schema 1 patch', [['alice', UNDECODABLE_PATCH], ['bob', RETIRED_PATCH]], []],
      ['an unreadable tip before a schema 1 patch', [['alice', CURRENT_PATCH], ['zed', RETIRED_PATCH]], ['bob']],
      ['an unreadable tip after a schema 1 patch', [['alice', RETIRED_PATCH]], ['bob']],
      ['an unreadable tip and no schema 1 patch', [['alice', CURRENT_PATCH]], ['bob']],
    ];

    it.each(cases)('answers the same for %s', async (_name, tips, missing) => {
      const { history } = await historyOf(tips);
      for (const writer of missing) {
        await history.updateRef(buildWriterRef(GRAPH, writer), MISSING_COMMIT);
      }

      const batched = await outcomeOf(async () => await hasSchema1WriterTip(scanOf(history)));
      const perWriter = await outcomeOf(async () => await perWriterSchema1Scan(history, GRAPH, new WordCodec()));

      expect(batched).toEqual(perWriter);
      expect(batched instanceof Error).toBe(perWriter instanceof Error);
    });
  });
});
