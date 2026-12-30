/** #1652: a Warp write stores the previous-version link of a property clear, and a set after it names the clear. */
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import type { Warp } from '../../../index.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';
import { disposeWarpFixtures, open, repository, retained, withStrandHost } from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  await disposeWarpFixtures();
});

async function write(warp: Warp, written: Intent): Promise<void> {
  retained(await warp.as('alice').execute(written));
}

describe('previous versions of a property clear in a repository', () => {
  it('links set, clear and set through a reopened Warp, and a clear of a key that was never set as a first write', async () => {
    const path = await repository();
    const warp = await open(path);
    await write(warp, Intent.createNode('doc', { title: 'one' }));
    await write(warp, Intent.patchNode('doc', { title: Intent.unset(), never: Intent.unset() }));
    await warp.close();
    const reopened = await open(path);
    await write(reopened, intent.property.set({ subject: 'doc', key: 'title', value: 'two' }));
    await reopened.close();

    const [created, cleared, set] = await withStrandHost(path, async (host) => await host.getWriterPatches('alice'));
    if (created === undefined || cleared === undefined || set === undefined) { throw new Error('expected three patches'); }
    const eventAt = (entry: typeof created, opIndex: number): EventId => new EventId(entry.patch.lamport, 'alice', entry.sha, opIndex);
    expect(created.patch.ops[1]).toMatchObject({ key: 'title', previous: [] });
    expect(cleared.patch.ops).toMatchObject([
      { type: 'PropertyClear', key: 'never', previous: [] },
      { type: 'PropertyClear', key: 'title', previous: [eventAt(created, 1)] },
    ]);
    expect(set.patch.ops).toMatchObject([{ key: 'title', previous: [eventAt(cleared, 1)] }]);
  });
});
