import { expect, it, vi } from 'vitest';
import Warp from '../../../src/application/Warp.ts';
import WarpAddress from '../../../src/application/WarpAddress.ts';
import GitStorage from '../../../src/application/GitStorage.ts';
import { TestAccess } from '../../helpers/WarpWriteFixture.ts';

const writes = vi.hoisted(() => ({
  reads: { close: vi.fn(), releasePins: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) },
  closeStreams: vi.fn<() => Promise<void>>(),
  close: vi.fn<() => Promise<void>>(),
}));
vi.mock('../../../src/application/WarpWriteComposition.ts', () => ({
  composeWarpWrites: async () => writes,
}));

it('releases the storage after a stream fails to cancel and preserves both failures', async () => {
  const streamFailure = new Error('stream cancellation failed');
  const storageFailure = new Error('storage release failed');
  writes.closeStreams.mockRejectedValue(streamFailure);
  writes.close.mockRejectedValue(storageFailure);
  const warp = await Warp.open(WarpAddress.of(GitStorage.at('.'), 'graph'), new TestAccess());

  const closed = warp.close();
  expect(warp.close()).toBe(closed);
  await expect(closed).rejects.toMatchObject({ errors: [streamFailure, storageFailure] });
  expect(writes.reads.releasePins).toHaveBeenCalledTimes(1);
  expect(writes.close).toHaveBeenCalledTimes(1);
});

it('attempts storage release after a pin release failure and reports both causes', async () => {
  const pinFailure = new Error('read pin release failed');
  const storageFailure = new Error('storage release failed');
  writes.closeStreams.mockResolvedValue(undefined);
  writes.reads.releasePins.mockRejectedValueOnce(pinFailure);
  writes.close.mockRejectedValueOnce(storageFailure);
  const warp = await Warp.open(WarpAddress.of(GitStorage.at('.'), 'graph'), new TestAccess());
  await expect(warp.close()).rejects.toMatchObject({ errors: [pinFailure, storageFailure] });
});
