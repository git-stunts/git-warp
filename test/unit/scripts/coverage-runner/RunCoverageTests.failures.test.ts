import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Oracle: git-stunts/git-warp#1302. A coverage run that is incomplete or failed exits 1, names
// the failure, closes Vitest and never touches the ratchet. The subprocess tests in
// `coverage-runner.test.ts` prove this end to end; these tests run the same paths in process,
// where a coverage report can see them, with the runner's Vitest and ratchet injected.

const INCOMPLETE_RUN = 'coverage-tests: incomplete or failed run; coverage ratchet unchanged';
const REPORT_ONLY = 'coverage-tests: reporting only; coverage ratchet unchanged';
const LANE_ROOT = '/lane';

const dependencies = vi.hoisted(() => ({
  createVitest: vi.fn(),
  applyLineRatchet: vi.fn(),
  shardDirectory: { path: '' },
}));
vi.mock('vitest/node', () => ({
  BaseSequencer: class {},
  createVitest: dependencies.createVitest,
  parseCLI: () => ({ filter: [], options: {} }),
}));
vi.mock('../../../../scripts/coverage-runner/ApplyLineRatchet.ts', () => ({ applyLineRatchet: dependencies.applyLineRatchet }));
vi.mock('../../../../scripts/coverage-runner/CoverageShardBlobs.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../scripts/coverage-runner/CoverageShardBlobs.ts')>(),
  get COVERAGE_SHARD_DIRECTORY() { return dependencies.shardDirectory.path; },
}));

type ModuleState = 'passed' | 'failed';

/** One finished test file, with one test in the same state. */
class FinishedModule {
  readonly moduleId: string;
  readonly children: { allTests(): readonly { result(): { state: ModuleState } }[] };
  private readonly outcome: ModuleState;

  constructor(name: string, outcome: ModuleState = 'passed') {
    this.moduleId = join(LANE_ROOT, name);
    this.outcome = outcome;
    this.children = { allTests: () => [{ result: () => ({ state: outcome }) }] };
  }

  state(): ModuleState {
    return this.outcome;
  }
}

type VitestDoubleOptions = {
  readonly selected?: readonly string[];
  readonly finished?: readonly FinishedModule[];
  readonly runErrors?: readonly Error[];
  readonly stateErrors?: readonly Error[];
  readonly teardownError?: string;
  readonly exitCode?: number;
  readonly startError?: Error;
};

/** The part of a `Vitest` instance that the runner uses. By default its run is complete and passes. */
class VitestDouble {
  readonly config = { root: LANE_ROOT, coverage: { reportsDirectory: 'coverage' } };
  readonly logger = { error: vi.fn() };
  readonly state: { getUnhandledErrors(): readonly Error[] };
  closed = 0;
  private readonly options: VitestDoubleOptions;

  constructor(options: VitestDoubleOptions) {
    this.options = options;
    this.state = { getUnhandledErrors: () => options.stateErrors ?? [] };
  }

  getRelevantTestSpecifications() {
    return Promise.resolve((this.options.selected ?? ['a.test.ts']).map((name) => ({ moduleId: join(LANE_ROOT, name) })));
  }

  start() {
    if (this.options.startError !== undefined) return Promise.reject(this.options.startError);
    if (this.options.exitCode !== undefined) process.exitCode = this.options.exitCode;
    return Promise.resolve({
      testModules: this.options.finished ?? [new FinishedModule('a.test.ts')],
      unhandledErrors: this.options.runErrors ?? [],
    });
  }

  mergeReports() {
    return this.start();
  }

  close() {
    this.closed += 1;
    if (this.options.teardownError !== undefined) this.logger.error(this.options.teardownError);
    return Promise.resolve();
  }
}

const originalArgv = process.argv;
const errors = vi.spyOn(console, 'error');
const logs = vi.spyOn(console, 'log');

beforeEach(() => {
  process.exitCode = 0;
  errors.mockReset().mockImplementation(() => undefined);
  logs.mockReset().mockImplementation(() => undefined);
  dependencies.applyLineRatchet.mockReset();
  dependencies.createVitest.mockReset();
  dependencies.shardDirectory.path = mkdtempSync(join(tmpdir(), 'coverage-failures-'));
});

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = 0;
  rmSync(dependencies.shardDirectory.path, { recursive: true, force: true });
  vi.resetModules();
});

/** Runs the runner script in this process with `args` and `options`; returns its Vitest double. */
async function run(args: readonly string[], options: VitestDoubleOptions): Promise<VitestDouble> {
  const vitest = new VitestDouble(options);
  dependencies.createVitest.mockResolvedValue(vitest);
  process.argv = [process.execPath, 'RunCoverageTests.ts', ...args];
  await import('../../../../scripts/RunCoverageTests.ts');
  return vitest;
}

describe('coverage runner failure paths in process', () => {
  it('reports a complete run without a failure, so the failures below have a passing control', async () => {
    const vitest = await run(['report'], {});

    expect(process.exitCode).toBe(0);
    expect(errors).not.toHaveBeenCalled();
    expect(logs).toHaveBeenCalledWith(REPORT_ONLY);
    expect(vitest.closed).toBeGreaterThan(0);
  });

  it.each<[string, VitestDoubleOptions]>([
    ['a selected file did not finish', { selected: ['a.test.ts', 'b.test.ts'] }],
    ['a test file failed', { finished: [new FinishedModule('a.test.ts', 'failed')] }],
    ['the run returned an unhandled error', { runErrors: [new Error('controlled run error')] }],
    ['the state holds an unhandled error', { stateErrors: [new Error('controlled state error')] }],
    ['the teardown logged an error', { teardownError: 'controlled teardown error' }],
    ['the run set a failing exit code', { exitCode: 1 }],
  ])('refuses the ratchet and exits 1 when %s', async (_label, options) => {
    const vitest = await run(['ratchet'], options);

    expect(process.exitCode).toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith(INCOMPLETE_RUN);
    expect(dependencies.applyLineRatchet).not.toHaveBeenCalled();
    expect(vitest.closed).toBeGreaterThan(0);
  });

  it('exits 1 with the cause when the ratchet update of a complete run fails', async () => {
    const failure = new Error('controlled ratchet failure');
    dependencies.applyLineRatchet.mockRejectedValueOnce(failure);
    const vitest = await run(['ratchet'], {});

    expect(process.exitCode).toBe(1);
    expect(dependencies.applyLineRatchet).toHaveBeenCalledOnce();
    expect(errors).toHaveBeenCalledExactlyOnceWith('coverage-tests: run failed; coverage ratchet unchanged', failure);
    expect(vitest.closed).toBeGreaterThan(0);
  });

  it.each([['ratchet'], ['shard', '1/1'], ['merge', '1']])('closes Vitest and exits 1 with the cause when the %s run rejects', async (...args) => {
    const failure = new Error('controlled run rejection');
    writeFileSync(join(dependencies.shardDirectory.path, 'blob-1-1.json'), '');
    const vitest = await run(args, { startError: failure });

    expect(process.exitCode).toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith('coverage-tests: run failed; coverage ratchet unchanged', failure);
    expect(dependencies.applyLineRatchet).not.toHaveBeenCalled();
    // A shard also makes a Vitest instance that lists the files for the plan.
    expect(vitest.closed).toBe(dependencies.createVitest.mock.calls.length);
  });

  it('exits 1 when a shard does not finish its files', async () => {
    const vitest = await run(['shard', '1/1'], { finished: [] });

    expect(process.exitCode).toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith('coverage-tests: shard 1/1 incomplete or failed');
    expect(vitest.closed).toBeGreaterThan(0);
  });

  it('exits 1 when the merged reports do not hold every selected file', async () => {
    writeFileSync(join(dependencies.shardDirectory.path, 'blob-1-1.json'), '');
    const vitest = await run(['merge', '1'], { finished: [] });

    expect(process.exitCode).toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith('coverage-tests: incomplete or failed merge; coverage ratchet unchanged');
    expect(vitest.closed).toBeGreaterThan(0);
  });
});
