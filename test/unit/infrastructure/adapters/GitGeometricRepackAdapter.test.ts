import { describe, expect, it, vi } from 'vitest';
import LoggerPort from '../../../../src/ports/LoggerPort.ts';
import GitGeometricRepackAdapter from '../../../../src/infrastructure/adapters/GitGeometricRepackAdapter.ts';
import { PACK_COUNT_THRESHOLD } from '../../../../src/infrastructure/adapters/GitPackDirectory.ts';

const REPACK = ['repack', '--geometric=2', '-d'];
const FAILED = 'Pack maintenance ended with an error';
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
    expect(repository.execute.mock.calls).toEqual([[{ args: REPACK }]]);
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

    expect(logger.warnings).toEqual([[FAILED, { reason: 'repack refused', packsBefore: ABOVE, packsAfter: ABOVE }]]);
  });

  it('reports the packs before and after a repack that Git finished past the time limit', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/slow', ABOVE);
    repository.repack = async () => {
      repository.packs = 1;
      await Promise.reject(new Error('Total operation timeout exceeded after 31065ms'));
    };

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[FAILED, {
      reason: 'Total operation timeout exceeded after 31065ms', packsBefore: ABOVE, packsAfter: 1,
    }]]);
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

    expect(logger.warnings).toEqual([[FAILED, {
      reason: 'Git command failed with code 128', stderr: logged, packsBefore: ABOVE, packsAfter: ABOVE,
    }]]);
  });

  it('adds no stderr when Git said nothing', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/quiet', ABOVE);
    repository.count.mockRejectedValueOnce(new FailedGitCommand(' \n'));

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([[FAILED, { reason: 'Git command failed with code 128' }]]);
  });

  it('keeps the reason of a failed repack when the packs cannot be counted after it', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/lost', ABOVE);
    repository.repack = async () => {
      repository.count.mockRejectedValueOnce(new Error('count failed'));
      await Promise.reject(new Error('repack refused'));
    };

    await saved(repository.maintenance({ logger }));

    expect(logger.warnings).toEqual([
      [FAILED, { reason: 'repack refused', packsBefore: ABOVE, packsAfter: null }],
      [FAILED, { reason: 'count failed' }],
    ]);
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

  it('reports a failed pack count as a warning and runs no repack', async () => {
    const logger = new RecordingLogger();
    const repository = new FakeRepository('/uncounted', ABOVE);
    repository.count.mockRejectedValueOnce('count failed');

    await saved(repository.maintenance({ logger }));

    expect(repository.execute).not.toHaveBeenCalled();
    expect(logger.warnings).toEqual([[FAILED, { reason: 'count failed' }]]);
  });

  it('stays silent when no logger is given', async () => {
    const repository = new FakeRepository('/silent', ABOVE);
    repository.count.mockRejectedValueOnce(new Error('count failed'));
    await expect(saved(repository.maintenance())).resolves.toBeUndefined();
  });
});
