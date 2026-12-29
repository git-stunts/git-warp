import { afterEach, expect, it, vi } from 'vitest';
import { ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import type { OpticReceipt } from '../../../index.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import { parseStrandBlob } from '../../../src/domain/utils/parseStrandBlob.ts';
import { buildStrandRef } from '../../../src/domain/utils/RefLayout.ts';
import GitCasStrandStoreAdapter from '../../../src/infrastructure/adapters/GitCasStrandStoreAdapter.ts';
import { disposeWarpFixtures, git, GRAPH, open, repository, storedStrand, withStrandHost } from '../../helpers/WarpWriteFixture.ts';

/** #1403: every reader that opens a well-formed descriptor of another graph reports it with one code, never as corruption. */
const MISMATCH = 'E_STRAND_GRAPH_MISMATCH';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function inventoryReceipt(path: string, strandId: string): Promise<OpticReceipt> {
  const view = issuedStrand(await open(path), strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const observation = await Optic(view).forPurpose(Purpose.of('tasks', 'display', 1)).entities().read();
  expect(await Array.fromAsync(observation)).toEqual([]);
  return await observation.receipt;
}

it('gives a strand lookup and an Optic receipt the same code when the descriptor content names another graph', async () => {
  const path = await repository();
  const strandId = await storedStrand(path, 'relabelled');
  const read = GitCasStrandStoreAdapter.prototype.readDescriptorRevision;
  vi.spyOn(GitCasStrandStoreAdapter.prototype, 'readDescriptorRevision').mockImplementation(
    async function (this: GitCasStrandStoreAdapter, graph, id, revision) {
      const stored = parseStrandBlob(await read.call(this, graph, id, revision), 'stored test descriptor');
      return new TextEncoder().encode(JSON.stringify({ ...stored, graphName: 'other' }));
    },
  );

  await expect(withStrandHost(path, async host => await host.getStrand(strandId))).rejects.toMatchObject({ code: MISMATCH });
  expect(await inventoryReceipt(path, strandId)).toMatchObject({ status: 'failed', cause: MISMATCH, records: 0, bytes: 0 });
});

it('gives the same code for a stored publication of another graph, and still reads the strands of this graph', async () => {
  const path = await repository();
  const localId = await storedStrand(path, 'local');
  const foreignId = await withStrandHost(path, async host => (await host.createStrand({ strandId: 'foreign' })).strandId, 'other');
  git(path, ['update-ref', buildStrandRef(GRAPH, foreignId), buildStrandRef('other', foreignId)]);

  const mismatch = { code: MISMATCH, context: { graphName: GRAPH, strandId: foreignId, descriptorGraphName: 'other' } };
  await expect(withStrandHost(path, async host => await host.getStrand(foreignId))).rejects.toMatchObject(mismatch);
  await expect(withStrandHost(path, async host => await host.listStrands())).rejects.toMatchObject(mismatch);
  expect(await inventoryReceipt(path, foreignId)).toMatchObject({ status: 'failed', cause: MISMATCH, records: 0, bytes: 0 });

  expect(await withStrandHost(path, async host => await host.getStrand(localId))).toMatchObject({ strandId: localId, graphName: GRAPH });
  expect(await inventoryReceipt(path, localId)).toMatchObject({ status: 'completed' });
});

it('keeps the corruption code for a stored descriptor that does not decode', async () => {
  const path = await repository();
  const publish = GitCasStrandStoreAdapter.prototype.publishDescriptor;
  vi.spyOn(GitCasStrandStoreAdapter.prototype, 'publishDescriptor').mockImplementation(
    async function (this: GitCasStrandStoreAdapter, request) {
      return await publish.call(this, { ...request, descriptor: new TextEncoder().encode('not json') });
    },
  );
  const strandId = await storedStrand(path, 'malformed');

  await expect(withStrandHost(path, async host => await host.getStrand(strandId))).rejects.toMatchObject({ code: 'E_STRAND_CORRUPT' });
});

it('passes only the graph mismatch through: a stored publication of another strand stays an unreadable descriptor', async () => {
  const path = await repository();
  const strandId = await storedStrand(path, 'own');
  const otherId = await storedStrand(path, 'neighbour');
  git(path, ['update-ref', buildStrandRef(GRAPH, strandId), buildStrandRef(GRAPH, otherId)]);

  await expect(withStrandHost(path, async host => await host.getStrand(strandId))).rejects.toMatchObject({
    code: 'E_STRAND_MISSING_OBJECT',
    context: { graphName: GRAPH, strandId, cause: 'strand descriptor publication identity mismatch' },
  });
});
