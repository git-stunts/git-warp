import { afterEach, expect, it, vi } from 'vitest';
import { ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import type { OpticReceipt } from '../../../index.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import { parseStrandBlob } from '../../../src/domain/utils/parseStrandBlob.ts';
import GitCasStrandStoreAdapter from '../../../src/infrastructure/adapters/GitCasStrandStoreAdapter.ts';
import { disposeWarpFixtures, open, repository, storedStrand, withStrandHost } from '../../helpers/WarpWriteFixture.ts';

/** #1403: every reader reports a well-formed descriptor of another graph with one code, never as corruption. */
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
