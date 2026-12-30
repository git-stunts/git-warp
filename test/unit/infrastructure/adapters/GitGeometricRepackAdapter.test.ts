import { GitPlumbingError } from '@git-stunts/plumbing/errors';
import { describe, expect, it, vi } from 'vitest';
import LoggerPort from '../../../../src/ports/LoggerPort.ts';
import GitGeometricRepackAdapter from '../../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import { PACK_COUNT_THRESHOLD } from '../../../../src/infrastructure/adapters/GitPackDirectory.ts';

const PREFLIGHT_FAILED = 'E_PACK_PREFLIGHT_FAILED';
const REPACK_UNCERTAIN = 'E_PACK_REPACK_UNCERTAIN';
const REPACK_DEADLINE = 'E_PACK_REPACK_DEADLINE';
const RECOUNT_FAILED = 'E_PACK_RECOUNT_FAILED';
const REPACK = ['repack', '--geometric=2', '-d'];
const NOT_STARTED = 'Pack maintenance started no repack: the packs could not be counted';
const UNCERTAIN = 'The repack command ended with an error, and what it did to the packs is not certain';
const DEADLINE = 'The repack command passed a deadline: it may have completed, or may still run';
const UNCOUNTED = 'The repack completed, but the packs could not be counted after it';
const ABOVE = PACK_COUNT_THRESHOLD + 1;

class RecordingLogger extends LoggerPort {
  readonly warnings: Array<readonly [string, unknown]> = [];
  override debug(): void {}
  override info(): void {}
  override warn(message: string, context?: unknown): void { this.warnings.push([message, context]); }
  override error(): void {}
  override child(): LoggerPort { return this; }
}

/** What `@git-stunts/plumbing` rejects with when Git exits with an error. */
class FailedGitCommand extends Error {
  readonly details: { readonly stderr: string };
  constructor(stderr: string) {
    super('Git command failed with code 128');
    this.details = { stderr };
  }
}

/** A repository whose pack count a test sets, and whose repack does what the test says. */
class FakeRepository {
  packs: number;
  repack: () => Promise<void>;
  readonly execute = vi.fn(async (_call: { args: string[] }): Promise<string> => { await this.repack(); return ''; });
  readonly count = vi.fn(async (): Promise<number> => await Promise.resolve(this.packs));
  readonly #path: string;

  constructor(path: string, packs: number, after = 1) {
    this.#path = path;
    this.packs = packs;
    this.repack = async () => { this.packs = after; await Promise.resolve(); };
  }

  path = async (): Promise<string> => await Promise.resolve(this.#path);

  maintenance(options: { logger?: LoggerPort; saveReturned?: () => Promise<void> } = {}): GitGeometricRepackAdapter {
    return new GitGeometricRepackAdapter({ plumbing: { execute: this.execute }, packs: this, ...options });
  }
}

async function saved(maintenance: GitGeometricRepackAdapter): Promise<void> {
  maintenance.afterSave();
  await maintenance.settled();
}

describe('GitGeometricRepackAdapter (#1041)', () => {
  it('runs one geometric repack when the pack count passes the threshold', async () => {
    const repository = new FakeRepository('/over', ABOVE);
    await saved(repository.maintenance());
    expect(repository.execute.mock.calls).toEqual([[{ args: REPACK, retryPolicy: expect.objectContaining({ maxAttempts: 1, totalTimeout: 150_000 }) }]]);
  });

  it.each([0, 1, PACK_COUNT_THRESHOLD])('counts but does not repack at %i packs', async (packs) => {
    const repository = new FakeRepository('/under', packs);
    await saved(repository.maintenance());
    expect(repository.count).toHaveBeenCalledTimes(1);
    expect(repository.execute).not.toHaveBeenCalled();
  });

  it('does nothing in the call that notes the save, and starts only once the save returned', async () => {
    const returned = Promise.withResolvers<void>();
    const repository = new FakeRepository('/deferred', ABOVE);
    const maintenance = repository.maintenance({ saveReturned: async () => { await returned.promise; } });

    maintenance.afterSave();
    await Promise.resolve();
    expect(repository.count).not.toHaveBeenCalled();

    returned.resolve();
    await maintenance.settled();
    expect(repository.execute).toHaveBeenCalledTimes(1);
  });

  it('by default starts only after every promise callback of the save ran', async () => {
    const repository = new FakeRepository('/default-hook', ABOVE);
    const path = vi.spyOn(repository, 'path');
    const maintenance = repository.maintenance();

    maintenance.afterSave();
    // The event loop runs no immediate before this chain of promise callbacks ends.
    for (let callback = 0; callback < 100; callback += 1) { await Promise.resolve(); }
    expect(path).not.toHaveBeenCalled();

    await maintenance.settled();
    expect(repository.execute).toHaveBeenCalledTimes(1);
  });

  it('runs one repack at a time, and counts again once for the saves that ended meanwhile', async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const repository = new FakeRepository('/busy', ABOVE);
    repository.repack = async () => { started.resolve(); await finish.promise; repository.packs = 1; };
    const maintenance = repository.maintenance();

    maintenance.afterSave();
    await started.promise;
    maintenance.afterSave();
    maintenance.afterSave();
    expect(repository.execute).toHaveBeenCalledTimes(1);
    finish.resolve();
    await maintenance.settled();

    // One count before the repack, one after it, and one for the two later saves together.
    expect(repository.count).toHaveBeenCalledTimes(3);
    expect(repository.execute).toHaveBeenCalledTimes(1);
  });

  it('starts no second repack of a repository that another opening is repacking', async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const first = new FakeRepository('/shared', ABOVE);
    first.repack = async () => { started.resolve(); await finish.promise; };
    const second = new FakeRepository('/shared', ABOVE);
    const running = first.maintenance();
    running.afterSave();
    await started.promise;

    const other = second.maintenance();
    await saved(other);
    expect(second.execute).not.toHaveBeenCalled();

    finish.resolve();
    await running.settled();
    await saved(other);
    expect(second.execute).toHaveBeenCalledTimes(1);
  });

  it('reports a refused or failed repack as a warning, and never rejects', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/failing', ABOVE);
    repository.repack = async () => await Promise.reject(new Error('repack refused'));
    const maintenance = repository.maintenance({ logger });

    await expect(saved(maintenance)).resolves.toBeUndefined();

    expect(logger.warnings).toEqual([[UNCERTAIN, { code: REPACK_UNCERTAIN, reason: 'repack refused', packsBefore: ABOVE, packsAfter: ABOVE }]]);
  });

  it.each([
    ['process', { timedOut: true }],
    ['total', { elapsedTotal: 150_001, totalTimeout: 150_000 }],
  ])('says that the outcome is open when the command passes the %s deadline, and does not run it again', async (_name, details) => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/slow', ABOVE);
    repository.repack = async () => {
      repository.packs = 1;
      await Promise.reject(new GitPlumbingError('stopped', 'execute', details));
    };

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[DEADLINE, { code: REPACK_DEADLINE, reason: 'stopped', packsBefore: ABOVE, packsAfter: 1 }]]);
    expect(repository.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the text of another error', new Error('Git command timed out')],
    ['another error with the details of a deadline', Object.assign(new Error('Git command timed out'), { details: { timedOut: true, totalTimeout: 1 } })],
    ['a plumbing error without a deadline', new GitPlumbingError('Git command timed out', 'execute', { timedOut: false })],
  ])('names no deadline from %s', async (_name, error) => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/no-deadline', ABOVE);
    repository.repack = async () => await Promise.reject(error);
    await saved(repository.maintenance({ logger }));
    expect(logger.warnings).toEqual([[UNCERTAIN, { code: REPACK_UNCERTAIN, reason: 'Git command timed out', packsBefore: ABOVE, packsAfter: ABOVE }]]);
  });

  it.each([
    ['what Git said', 'fatal: no\n', 'fatal: no'],
    ['only the last 2,000 UTF-16 code units of a long text', `${'x'.repeat(3000)}fatal: no`, `${'x'.repeat(1991)}fatal: no`],
    ['no half of a character that the limit cuts', `\u{1F600}${'x'.repeat(1999)}`, 'x'.repeat(1999)],
    ['a whole character at the start of a short text', '\u{1F600} fatal: no', '\u{1F600} fatal: no'],
  ])('adds %s to the warning', async (_name, stderr, logged) => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/refused', ABOVE);
    repository.repack = async () => await Promise.reject(new FailedGitCommand(stderr));

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[UNCERTAIN, {
      code: REPACK_UNCERTAIN, reason: 'Git command failed with code 128', stderr: logged, packsBefore: ABOVE, packsAfter: ABOVE,
    }]]);
  });

  it.each([
    ['a value without a string form', Object.create(null), 'The failure has no readable reason'],
    ['an error whose stderr is not text', Object.assign(new Error('repack refused'), { details: { stderr: 128 } }), 'repack refused'],
    ['a plumbing error without details', Object.assign(new GitPlumbingError('repack refused', 'execute'), { details: null }), 'repack refused'],
  ])('reports a repack that fails with %s, does not reject, and releases the repository', async (_name, failure, reason) => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/malformed', ABOVE);
    repository.repack = async () => await Promise.reject(failure);

    const settled = await Promise.allSettled([saved(repository.maintenance({ logger }))]);
    const later = new FakeRepository('/malformed', ABOVE);
    await saved(later.maintenance());

    expect.soft(later.execute).toHaveBeenCalledTimes(1);
    expect.soft(settled).toEqual([{ status: 'fulfilled', value: undefined }]);
    expect.soft(logger.warnings).toEqual([[UNCERTAIN, { code: REPACK_UNCERTAIN, reason, packsBefore: ABOVE, packsAfter: ABOVE }]]);
  });

  it('adds no stderr when Git said nothing', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/quiet', ABOVE);
    repository.count.mockRejectedValueOnce(new FailedGitCommand(' \n'));

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[NOT_STARTED, { code: PREFLIGHT_FAILED, reason: 'Git command failed with code 128' }]]);
  });

  it('reports a failed repack first and a failed recount beside it, in one warning', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/lost', ABOVE);
    repository.repack = async () => {
      repository.count.mockRejectedValueOnce(new FailedGitCommand('fatal: no count'));
      await Promise.reject(new Error('repack refused'));
    };

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[UNCERTAIN, {
      code: REPACK_UNCERTAIN, reason: 'repack refused', packsBefore: ABOVE, packsAfter: null,
      recount: { reason: 'Git command failed with code 128', stderr: 'fatal: no count' },
    }]]);
  });

  it('says that the repack completed when only the count after it fails', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/done', ABOVE);
    repository.repack = async () => { repository.count.mockRejectedValueOnce(new Error('count failed')); await Promise.resolve(); };

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[UNCOUNTED, { code: RECOUNT_FAILED, reason: 'count failed', packsBefore: ABOVE, packsAfter: null }]]);
  });

  it.each([
    ['completed', async () => { await Promise.resolve(); }],
    ['was refused', async () => await Promise.reject(new Error('repack refused'))],
  ])('waits for another threshold above the count before a repack that %s, when the count after it is not known', async (_name, outcome) => {
    const repository = new FakeRepository('/unknown', ABOVE);
    repository.repack = async () => { repository.count.mockRejectedValueOnce(new Error('count failed')); await outcome(); };
    const maintenance = repository.maintenance();
    await saved(maintenance);

    repository.packs = ABOVE + PACK_COUNT_THRESHOLD;
    await saved(maintenance);
    expect(repository.execute).toHaveBeenCalledTimes(1);

    repository.packs += 1;
    await saved(maintenance);
    expect(repository.execute).toHaveBeenCalledTimes(2);
  });

  it('logs nothing about a repack that completed', async () => {
    const logger = new RecordingLogger();
    await saved(new FakeRepository('/fine', ABOVE).maintenance({ logger }));
    expect(logger.warnings).toEqual([]);
  });

  it('waits for another threshold of packs after a repack that left too many, then goes back to the threshold', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/stuck', ABOVE);
    repository.repack = async () => await Promise.reject(new Error('read-only repository'));
    const maintenance = repository.maintenance({ logger });
    await saved(maintenance);

    repository.packs = ABOVE + PACK_COUNT_THRESHOLD;
    await saved(maintenance);
    expect(repository.execute).toHaveBeenCalledTimes(1);

    repository.packs += 1;
    await saved(maintenance);
    expect(repository.execute).toHaveBeenCalledTimes(2);

    repository.packs = 1;
    await saved(maintenance);
    repository.packs = ABOVE;
    await saved(maintenance);
    expect(repository.execute).toHaveBeenCalledTimes(3);
  });

  it('says that no repack started when the packs cannot be counted', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/uncounted', ABOVE);
    repository.count.mockRejectedValueOnce('count failed');

    await saved(repository.maintenance({ logger }));

    expect(repository.execute).not.toHaveBeenCalled();
    expect(logger.warnings).toEqual([[NOT_STARTED, { code: PREFLIGHT_FAILED, reason: 'count failed' }]]);
  });

  it('says that no repack started when the pack directory cannot be found', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/pathless', ABOVE);
    vi.spyOn(repository, 'path').mockRejectedValueOnce(new Error('no directory'));
    await saved(repository.maintenance({ logger }));
    expect(repository.execute).not.toHaveBeenCalled();
    expect(logger.warnings).toEqual([[NOT_STARTED, { code: PREFLIGHT_FAILED, reason: 'no directory' }]]);
  });

  it('stays silent when no logger is given', async () => {
    const repository = new FakeRepository('/silent', ABOVE);
    repository.count.mockRejectedValueOnce(new Error('count failed'));
    await expect(saved(repository.maintenance())).resolves.toBeUndefined();
  });
});
