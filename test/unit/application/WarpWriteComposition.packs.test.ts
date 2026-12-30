import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { LoggerPort } from '../../../index.ts';
import GitPackDirectory, { PACK_COUNT_THRESHOLD } from '../../../src/infrastructure/adapters/GitPackDirectory.ts';
import GitGeometricRepackAdapter from '../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import { packFiles, writePacks } from '../../helpers/GitPackFixture.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

class RecordingLogger extends LoggerPort {
  readonly warnings: string[] = [];
  override debug(): void {}
  override info(): void {}
  override error(): void {}
  override warn(message: string): void { this.warnings.push(message); }
  override child(): LoggerPort { return this; }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture.disposeWarpFixtures();
});

describe('Pack maintenance of a composed Warp (#1041)', () => {
  it('returns a save before maintenance starts, and close waits for the maintenance', async () => {
    const path = await fixture.repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const count = vi.spyOn(GitPackDirectory.prototype, 'count');
    const warp = await fixture.open(path);

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(count).not.toHaveBeenCalled();
    expect(packFiles(path).length).toBeGreaterThan(PACK_COUNT_THRESHOLD);
    await warp.close();
    expect(count).toHaveBeenCalled();
    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
  });

  it('keeps the save and warns when maintenance fails', async () => {
    vi.spyOn(GitPackDirectory.prototype, 'count').mockRejectedValue(new Error('count failed'));
    const logger = new RecordingLogger();
    const warp = await fixture.open(await fixture.repository(), {}, new fixture.TestAccess(), { logger });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));
    await warp.close();

    expect(logger.warnings).toEqual(['Pack maintenance started no repack: the packs could not be counted']);
  });

  it('notes no save for a denied writer', async () => {
    const afterSave = vi.spyOn(GitGeometricRepackAdapter.prototype, 'afterSave');
    const warp = await fixture.open(await fixture.repository(), {}, new fixture.TestAccess(['mallory']));

    fixture.unpublished(await warp.as('mallory').execute(intent.node.add({ subject: 'n' })));
    expect(afterSave).not.toHaveBeenCalled();

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));
    expect(afterSave).toHaveBeenCalledTimes(1);
  });
});
