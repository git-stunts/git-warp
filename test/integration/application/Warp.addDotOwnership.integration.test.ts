import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import GitStorage from '../../../src/application/GitStorage.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveConeWrites, resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

describe('persisted patch admission on Git', () => {
  afterEach(fixture.disposeWarpFixtures);

  it('refuses an add with a foreign dot before publishing a new cone basis', async () => {
    const path = await fixture.repository();
    const warp = await fixture.open(path);
    fixture.retained(await warp.as('local').execute(intent.node.add({ subject: 'kept' })));
    await warp.close();
    await fixture.unseen(path, 'peer', (patch) => { patch.addNode('tail'); });
    const refs = fixture.git(path, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const storage = await GitStorage.open({ cwd: path });

    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const { history } = resolveConeWrites(storage);
      const codec = new CborCodec();
      const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
        timelineName: fixture.GRAPH, codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
      });
      try {
        const feed = new GitConePatchFeedAdapter({
          history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec,
        });
        const store = new GitConeRecordStoreAdapter({ history, codec: ports.codec, random: ports.random });
        const lane = ConeLaneBasis.ofLane({ lane: fixture.GRAPH, store, feed });
        // Keep on-disk history intact and substitute the invalid shape only at CBOR decode.
        const decode = vi.spyOn(codec, 'decode').mockReturnValueOnce({
          schema: 2, writer: 'peer', lamport: 2, context: {},
          ops: [{ type: 'NodeAdd', node: 'tail', dot: { writerId: 'local', counter: 19 } }],
        });

        await expect(lane.advance()).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
        expect(decode).toHaveBeenCalledTimes(1);
        expect(fixture.git(path, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refs);
      } finally {
        await services.materializations.close();
      }
    } finally {
      await storage.close();
    }
  });
});
