import { mkdtempSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import handleDoctor from '../../../bin/cli/commands/doctor-v19.ts';
import { CODES } from '../../../bin/cli/commands/doctor/codes.ts';
import { intent } from '../../../advanced.ts';
import { LoggerPort } from '../../../index.ts';
import GitGeometricRepackAdapter from '../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import GitPackDirectory, { PACK_COUNT_THRESHOLD } from '../../../src/infrastructure/adapters/GitPackDirectory.ts';
import { openDefaultGitPlumbing } from '../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { keepImportPacks, objectContents, objectIds, packFiles, writePacks } from '../../helpers/GitPackFixture.ts';
import { disposeWarpFixtures, git, GRAPH, materialized, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

const TIMEOUT_MS = 180_000;
/** Saves of one bulk load. Under `keepImportPacks` each save leaves several packs; the test asserts the total. */
const BULK_SAVES = 25;

class RecordingLogger extends LoggerPort {
  readonly warnings: Array<readonly [string, unknown]> = [];
  override debug(): void {}
  override info(): void {}
  override warn(message: string, context?: unknown): void { this.warnings.push([message, context]); }
  override error(): void {}
  override child(): LoggerPort { return this; }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function maintenanceOf(path: string, logger?: LoggerPort): Promise<GitGeometricRepackAdapter> {
  const plumbing = await openDefaultGitPlumbing(path);
  return new GitGeometricRepackAdapter({ plumbing, packs: new GitPackDirectory({ plumbing }), logger });
}

async function maintain(path: string, logger?: LoggerPort): Promise<void> {
  const maintenance = await maintenanceOf(path, logger);
  maintenance.afterSave();
  await maintenance.settled();
}

/** A clone that left the blobs at its remote, with one promisor pack and no automatic GC. */
async function partialClone(): Promise<string> {
  const source = await repository();
  writePacks(source, 1, 'remote');
  git(source, ['config', 'uploadpack.allowFilter', 'true']);
  const clone = join(mkdtempSync(join(tmpdir(), 'pack-maintenance-partial-')), 'clone');
  git(source, ['clone', '--quiet', '--no-checkout', '--filter=blob:none', `file://${source}`, clone]);
  git(clone, ['config', 'gc.auto', '0']);
  return clone;
}

async function repositoryWith(key: string): Promise<string> {
  const path = await repository();
  git(path, ['config', key, 'true']);
  return path;
}

async function packCountFinding(path: string): Promise<unknown> {
  const { human } = await handleDoctor({
    options: { repo: path, lane: GRAPH, json: true, jsonl: false, writer: 'doctor', writerExplicit: false, help: false },
    args: [],
  });
  const payload: { findings: Array<{ id: string }> } = JSON.parse(human);
  return payload.findings.find((finding) => finding.id === 'pack-count');
}

describe('pack maintenance on real Git (#1041)', () => {
  it('bounds the packs a bulk load left, loses no object, and doctor reports both states', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    keepImportPacks(path);
    const paused = vi.spyOn(GitGeometricRepackAdapter.prototype, 'afterSave').mockImplementation(() => {});
    const warp = await open(path);
    for (let index = 0; index < BULK_SAVES; index += 1) {
      retained(await warp.as('alice').execute(intent.node.add({ subject: `node:${String(index)}` })));
    }
    expect(packFiles(path).length).toBeGreaterThan(PACK_COUNT_THRESHOLD);
    expect(await packCountFinding(path)).toMatchObject({ status: 'warn', code: CODES.PACK_COUNT_EXCEEDED });
    const ids = objectIds(path);
    const contents = objectContents(path, ids);

    paused.mockRestore();
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'node:last' })));
    await warp.close();

    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
    expect(objectContents(path, ids)).toBe(contents);
    git(path, ['fsck', '--full', '--strict']);
    expect((await materialized(path)).nodes).toHaveLength(BULK_SAVES + 1);
    expect(await packCountFinding(path)).toMatchObject({ status: 'ok', code: CODES.PACK_COUNT_OK });
  });

  it('serves a reader session that is open across the repack', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const blobs = Array.from({ length: PACK_COUNT_THRESHOLD + 1 }, (_unused, index) => git(path, ['rev-parse', `fixture-${String(index)}:fixture.txt`]));
    const history = new GitTimelineHistoryAdapter({ plumbing: await openDefaultGitPlumbing(path) });
    const read = async (): Promise<string[]> => {
      const contents: string[] = [];
      for (const blob of blobs) { contents.push(Buffer.from(await history.readBlob(blob)).toString('utf8')); }
      return contents;
    };
    try {
      const expected = blobs.map((_blob, index) => `fixture-${String(index)}`);
      expect(await read()).toEqual(expected);
      const [, during] = await Promise.all([maintain(path), read()]);
      expect(during).toEqual(expected);
      expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
      expect(await read()).toEqual(expected);
    } finally {
      await history.close();
    }
  });

  it('converges over repeated import bursts', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    for (const burst of ['first', 'second', 'third']) {
      writePacks(path, PACK_COUNT_THRESHOLD + 1, burst);
      const ids = objectIds(path);
      const contents = objectContents(path, ids);
      await maintain(path);
      expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
      expect(objectContents(path, ids)).toBe(contents);
    }
  });

  it('keeps garbage through an operator cruft GC, then a repack, then a second cruft GC', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    git(path, ['config', 'maintenance.auto', 'false']);
    git(path, ['config', 'maintenance.strategy', 'incremental']);
    writePacks(path, 1, 'garbage');
    git(path, ['update-ref', '-d', 'refs/heads/garbage-0']);
    git(path, ['gc', '--cruft', '--prune=never', '--quiet']);
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const ids = objectIds(path);
    const contents = objectContents(path, ids);

    await maintain(path);

    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
    expect(objectContents(path, ids)).toBe(contents);
    git(path, ['gc', '--cruft', '--prune=never', '--quiet']);
    expect(objectContents(path, ids)).toBe(contents);
  });

  it.each([
    ['in a partial clone', partialClone],
    ['while repack.writeBitmaps is true', async () => await repositoryWith('repack.writeBitmaps')],
    ['while pack.writeBitmaps is true', async () => await repositoryWith('pack.writeBitmaps')],
  ])('cannot repack %s, warns with what Git said, and doctor names a command that works', { timeout: TIMEOUT_MS }, async (_name, prepare) => {
    const path = await prepare();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const packs = packFiles(path).length;
    const ids = objectIds(path);
    const contents = objectContents(path, ids);
    const logger = new RecordingLogger();

    await maintain(path, logger);

    expect(packFiles(path)).toHaveLength(packs);
    expect(logger.warnings).toEqual([['Pack maintenance ended with an error', {
      reason: 'Git command failed with code 128', stderr: expect.stringContaining('fatal: '), packsBefore: packs, packsAfter: packs,
    }]]);
    expect(await packCountFinding(path)).toMatchObject({ fix: expect.stringContaining('then run `git gc --cruft`') });
    git(path, ['gc', '--cruft', '--quiet']);
    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
    expect(objectContents(path, ids)).toBe(contents);
  });

  it('cannot reduce kept packs with either command of doctor until their .keep files are gone', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const packs = packFiles(path);
    const ids = objectIds(path);
    const contents = objectContents(path, ids);
    const keeps = packs.map((pack) => join(path, '.git', 'objects', 'pack', pack.replace(/\.pack$/u, '.keep')));
    for (const keep of keeps) { writeFileSync(keep, ''); }

    git(path, ['repack', '--geometric=2', '-d']);
    git(path, ['gc', '--cruft', '--quiet']);
    expect(packFiles(path)).toEqual(expect.arrayContaining(packs));

    for (const keep of keeps) { unlinkSync(keep); }
    git(path, ['repack', '--geometric=2', '-d']);
    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
    expect(objectContents(path, ids)).toBe(contents);
  });

  it('leaves the partial pack of a stopped repack to a git gc after gc.pruneExpire', async () => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const packs = join(path, '.git', 'objects', 'pack');
    writeFileSync(join(packs, 'tmp_pack_fresh'), 'partial');
    writeFileSync(join(packs, 'tmp_pack_old'), 'partial');
    utimesSync(join(packs, 'tmp_pack_old'), 1, 1);

    await maintain(path);
    expect(readdirSync(packs)).toEqual(expect.arrayContaining(['tmp_pack_fresh', 'tmp_pack_old']));
    git(path, ['gc', '--cruft', '--quiet']);
    expect(readdirSync(packs).filter((file) => file.startsWith('tmp_pack_'))).toEqual(['tmp_pack_fresh']);
  });

  it('leaves a repository with no pack alone', async () => {
    const path = await repository();
    await maintain(path);
    expect(packFiles(path)).toEqual([]);
  });
});
