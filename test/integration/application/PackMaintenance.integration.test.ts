import { readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import handleDoctor from '../../../bin/cli/commands/doctor-v19.ts';
import { CODES } from '../../../bin/cli/commands/doctor/codes.ts';
import type { DoctorFinding, DoctorPayload } from '../../../bin/cli/commands/doctor/types.ts';
import { intent } from '../../../advanced.ts';
import type { LoggerPort } from '../../../index.ts';
import GitGeometricRepackAdapter from '../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import GitPackDirectory, { PACK_COUNT_THRESHOLD } from '../../../src/infrastructure/adapters/GitPackDirectory.ts';
import type { GitPlumbing } from '../../../src/infrastructure/adapters/gitErrorClassification.ts';
import { openDefaultGitPlumbing } from '../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import CapturingLogger from '../../helpers/CapturingLogger.ts';
import { keepImportPacks, objectContents, objectIds, packFiles, writePacks } from '../../helpers/GitPackFixture.ts';
import { disposeWarpFixtures, git, GRAPH, materialized, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

const TIMEOUT_MS = 180_000;
/** Saves of one bulk load. Under `keepImportPacks` each save leaves several packs; the test asserts the total. */
const BULK_SAVES = 25;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function maintain(path: string, logger?: LoggerPort): Promise<void> {
  await maintainWith(await openDefaultGitPlumbing(path), logger);
}

async function maintainWith(plumbing: GitPlumbing, logger?: LoggerPort): Promise<void> {
  const maintenance = new GitGeometricRepackAdapter({ plumbing, packs: new GitPackDirectory({ plumbing }), logger });
  maintenance.afterSave();
  await maintenance.settled();
}

type RepackResult = Readonly<{ code: number; stderr: string; timedOut?: boolean }>;

/** Real plumbing whose repack process only ends as the test says. Returns the starts of that process. */
async function plumbingWhoseRepack(path: string, ends: () => RepackResult): Promise<{ plumbing: GitPlumbing; starts: () => number }> {
  const plumbing = await openDefaultGitPlumbing(path);
  const real = plumbing.executeStream.bind(plumbing);
  let starts = 0;
  vi.spyOn(plumbing, 'executeStream').mockImplementation(async (options) => {
    if (options.args[0] !== 'repack') { return await real(options); }
    starts += 1;
    return { async *[Symbol.asyncIterator]() {}, collect: async () => await Promise.resolve(''), finished: Promise.resolve(ends()) };
  });
  return { plumbing, starts: () => starts };
}

/** Records the time limit that the process runner of plumbing gets for each Git command. The runner still runs it. */
function recordTimeLimits(plumbing: GitPlumbing): Map<string, number[]> {
  const run = Reflect.get(plumbing, 'runner');
  const limits = new Map<string, number[]>();
  Reflect.set(plumbing, 'runner', async (options: { readonly args: readonly string[]; readonly timeout: number }) => {
    const command = String(options.args[0]);
    limits.set(command, [...(limits.get(command) ?? []), options.timeout]);
    return await run(options);
  });
  return limits;
}

/** A clone that left the blobs at its remote, with one promisor pack and no automatic GC. */
async function partialClone(): Promise<string> {
  const source = await repository();
  writePacks(source, 1, 'remote');
  git(source, ['config', 'uploadpack.allowFilter', 'true']);
  // The fixture removes this directory, and the clone with it.
  const clone = join(await repository(), 'clone');
  git(source, ['clone', '--quiet', '--no-checkout', '--filter=blob:none', `file://${source}`, clone]);
  git(clone, ['config', 'gc.auto', '0']);
  return clone;
}

/**
 * In a partial clone, `git repack` still writes the pack names to its child process when that process has
 * stopped. So SIGPIPE sometimes ends it before it can exit with 128, and git-warp reports a process without an
 * exit code as null (#1041). With a bitmap setting, `git repack` itself stops before it starts a child process.
 */
const REFUSED_BY_CHILD = /^Git command failed with code (?:128|null)$/;
const REFUSED = /^Git command failed with code 128$/;
const NO_REV_LIST = 'fatal: cannot use internal rev list with --stdin-packs';
const NO_BITMAPS = 'fatal: Incremental repacks are incompatible with bitmap indexes.';

async function repositoryWith(key: string): Promise<string> {
  const path = await repository();
  git(path, ['config', key, 'true']);
  return path;
}

async function packCountFinding(path: string): Promise<DoctorFinding | undefined> {
  const { human } = await handleDoctor({
    options: { repo: path, lane: GRAPH, json: true, jsonl: false, writer: 'doctor', writerExplicit: false, help: false },
    args: [],
  });
  const payload: DoctorPayload = JSON.parse(human);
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
    ['in a partial clone', partialClone, REFUSED_BY_CHILD, NO_REV_LIST],
    ['while repack.writeBitmaps is true', async () => await repositoryWith('repack.writeBitmaps'), REFUSED, NO_BITMAPS],
    ['while pack.writeBitmaps is true', async () => await repositoryWith('pack.writeBitmaps'), REFUSED, NO_BITMAPS],
  ])('cannot repack %s, warns with what Git said, and doctor names a command that works', { timeout: TIMEOUT_MS }, async (_name, prepare, reason, said) => {
    const path = await prepare();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const packs = packFiles(path).length;
    const ids = objectIds(path);
    const contents = objectContents(path, ids);
    const logger = new CapturingLogger();

    await maintain(path, logger);

    expect(packFiles(path)).toHaveLength(packs);
    expect(logger.warnings).toEqual([['The repack command ended with an error, and what it did to the packs is not certain', {
      code: 'E_PACK_REPACK_UNCERTAIN', reason: expect.stringMatching(reason), stderr: expect.stringContaining(said), packsBefore: packs, packsAfter: packs,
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

  it.each([
    ['a held lock', { code: 128, stderr: "fatal: Unable to create 'x.lock': File exists." }, 'The repack command ended with an error, and what it did to the packs is not certain'],
    ['the process deadline', { code: 137, stderr: '', timedOut: true }, 'The repack command passed a deadline: it may have completed, or may still run'],
  ])('starts the repack process once when it ends with %s', async (_name, result, warning) => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const { plumbing, starts } = await plumbingWhoseRepack(path, () => result);
    const logger = new CapturingLogger();

    await maintainWith(plumbing, logger);

    expect(starts()).toBe(1);
    expect(logger.warnings).toEqual([[warning, expect.objectContaining({ packsBefore: PACK_COUNT_THRESHOLD + 1 })]]);
  });

  it('gives the repack process 1,800,000 ms, and leaves every other command at the default of plumbing', async () => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    const plumbing = await openDefaultGitPlumbing(path);
    const limits = recordTimeLimits(plumbing);

    await maintainWith(plumbing);

    expect(limits.get('repack')).toEqual([1_800_000]);
    limits.delete('repack');
    expect([...new Set([...limits.values()].flat())]).toEqual([120_000]);
    expect(packFiles(path).length).toBeLessThanOrEqual(PACK_COUNT_THRESHOLD);
  });

  it('takes a repack that ends just before its process deadline as completed', async () => {
    const path = await repository();
    writePacks(path, PACK_COUNT_THRESHOLD + 1);
    vi.useFakeTimers({ toFake: ['performance'] });
    const { plumbing, starts } = await plumbingWhoseRepack(path, () => { vi.advanceTimersByTime(1_799_999); return { code: 0, stderr: '' }; });
    const logger = new CapturingLogger();

    await maintainWith(plumbing, logger);

    expect(starts()).toBe(1);
    expect(logger.warnings).toEqual([]);
  });

  it('leaves a repository with no pack alone', async () => {
    const path = await repository();
    await maintain(path);
    expect(packFiles(path)).toEqual([]);
  });
});
