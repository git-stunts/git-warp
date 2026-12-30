import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import GitPackDirectory, { PACK_COUNT_THRESHOLD } from '../../../src/infrastructure/adapters/GitPackDirectory.ts';
import GitGeometricRepackAdapter from '../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import CapturingLogger from '../../helpers/CapturingLogger.ts';
import { packFiles, writePacks } from '../../helpers/GitPackFixture.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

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
    const logger = new CapturingLogger();
    const warp = await fixture.open(await fixture.repository(), {}, new fixture.TestAccess(), { logger });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));
    await warp.close();

    expect(logger.warnings).toEqual([['Pack maintenance started no repack: the packs could not be counted', {
      code: 'E_PACK_PREFLIGHT_FAILED', reason: 'count failed',
    }]]);
  });

  it('notes a granted write that rejects, whose content can have left packs', async () => {
    const afterSave = vi.spyOn(GitGeometricRepackAdapter.prototype, 'afterSave');
    const defect = new TypeError('a defect');
    vi.spyOn(ConeLaneBasis.prototype, 'writePremise').mockRejectedValueOnce(defect);
    const warp = await fixture.open(await fixture.repository());

    await expect(warp.as('alice').execute(intent.node.add({ subject: 'n' }))).rejects.toBe(defect);

    expect(afterSave).toHaveBeenCalledTimes(1);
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
