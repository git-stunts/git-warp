import { afterEach, describe, expect, it, vi } from 'vitest';

import SelectionCostLedger from '../../performance/selection-cost/SelectionCostLedger.ts';
import RootCost from '../../performance/selection-cost/RootCost.ts';
import WorkloadCost from '../../performance/selection-cost/WorkloadCost.ts';

// Runs the actual #816 benchmark entry points, as the run scripts do, on inputs
// small enough for the unit harness. Each import executes the module's top level.

const originalArgv = process.argv;
const originalExitCode = process.exitCode;

/** A representative cost of one write per sample whose categories are exactly `plane` and `nonPlane` bytes. */
function cost(plane: number, nonPlane: number): WorkloadCost {
  const total = plane + nonPlane;
  return new WorkloadCost({
    workload: 'f1', role: 'representative', writes: 60, total, plane, nonPlane, p95: total, p99: total, max: total,
    categories: { 'selection:OrdinalBitmapBlock:live': plane, node: nonPlane },
    directoryPages: { mean: 0, max: 0 }, latencyMs: { mean: 0, p99: 0, max: 0 }, operations: {}, roots: RootCost.zero().toJSON(),
  });
}

/** Imports the entry point fresh with the given arguments, and returns what it wrote to standard output. */
async function run(entry: string, args: readonly string[]): Promise<{ stdout: string; exitCode: typeof process.exitCode }> {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const log = vi.spyOn(console, 'log').mockReturnValue(undefined);
  process.argv = ['node', entry, ...args];
  process.exitCode = undefined;
  vi.resetModules();
  await import(`../../performance/${entry}`);
  const written = [...stdout.mock.calls.map(([chunk]) => String(chunk)), ...log.mock.calls.map((line) => `${line.map(String).join(' ')}\n`)];
  return { stdout: written.join(''), exitCode: process.exitCode };
}

/** Runs the ledger entry point on the given runs, read from standard input. */
async function ledger(baseline: WorkloadCost, candidate: WorkloadCost): Promise<{ stdout: string; exitCode: typeof process.exitCode }> {
  const input = JSON.stringify({ baseline: [baseline], candidate: [candidate] });
  // The entry point reads standard input whole through stream/consumers; supply the runs there.
  vi.doMock('node:stream/consumers', () => ({ text: () => Promise.resolve(input) }));
  return await run('selection-cost-ledger.ts', []);
}

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.doUnmock('node:stream/consumers');
  vi.doUnmock('../../performance/selection-cost/SelectionWorkloadCatalog.ts');
  vi.doUnmock('../../performance/selection-cost/SelectionCostRunner.ts');
  vi.doUnmock('../../performance/selection-memory/SelectionReadMeasure.ts');
  vi.doUnmock('../../../src/domain/services/cone/ConeFoldSession.ts');
  vi.doUnmock('../../../src/domain/services/cone/ConeFold.ts');
});

describe('selection cost benchmark entry points (#816)', () => {
  it('prints the ledger and exits 0 when no representative workload regresses past the stop ratio', async () => {
    const result = await ledger(cost(100, 900), cost(110, 900));
    expect(result.stdout).toContain('| f1 | representative |');
    expect(result.stdout).not.toContain('STOP:');
    expect(result.exitCode).toBe(0);
  });

  it('prints a STOP line and exits 1 when a representative workload regresses past the stop ratio', async () => {
    const result = await ledger(cost(100, 900), cost(300, 900));
    expect(result.stdout).toContain('STOP: f1 regresses the net write by 20.00%\n');
    expect(result.exitCode).toBe(1);
  });

  it('measures only the named workloads at the given F1 size, and prints their costs as JSON', async () => {
    const result = await run('selection-write-cost.ts', ['60', 'f1']);
    // The ledger reads this output as both runs: it parses, and it names the one measured workload.
    const measured = SelectionCostLedger.fromJson(`{"baseline":${result.stdout},"candidate":${result.stdout}}`);
    expect(measured.entries.map((entry) => [entry.workload, entry.candidate.role, entry.candidate.writes])).toEqual([['f1', 'representative', 60]]);
    expect(result.stdout.endsWith('}\n]\n')).toBe(true);
    expect(result.exitCode).toBeUndefined();
  });

  it('folds a one-patch witness history into a Git record trie and reports the plane members within the flush budget', async () => {
    const result = await run('selection-memory-witness.ts', ['250', '1']);
    const line = result.stdout.split('\n').find((candidate) => candidate.startsWith('SELECTION_WITNESS '));
    for (const field of [
      '"dotsPerWriter":250', '"writers":1', '"patches":1', '"expectedLive":150', '"live":150', '"expectedLabelMembers":50', '"labelMembers":50', '"labelBlocks":4',
    ]) {
      expect(line).toContain(field);
    }
    expect(result.exitCode).toBeUndefined();
  });

  it('pages through selections that few and most elements of the witness history match, and checks how many they give', async () => {
    // The first patch removes 50 of its nodes, so none of its edges is present; the second has the `rare` node and edge.
    const result = await run('selection-memory-witness.ts', ['500', '1']);
    const line = result.stdout.split('\n').find((candidate) => candidate.startsWith('SELECTION_WITNESS '));
    const { reads } = JSON.parse(line?.slice('SELECTION_WITNESS '.length) ?? '{}');
    const memory = { peakRssBytes: expect.any(Number), peakHeapUsedBytes: expect.any(Number), peakArrayBuffersBytes: expect.any(Number) };
    expect(reads).toEqual([
      { selection: 'nodes few', expected: 1, selected: 1, pages: 1, ...memory },
      { selection: 'nodes most', expected: 315, selected: 315, pages: 1, ...memory },
      { selection: 'edges few', expected: 1, selected: 1, pages: 1, ...memory },
      { selection: 'edges most', expected: 45, selected: 45, pages: 1, ...memory },
    ]);
    expect(result.exitCode).toBeUndefined();
  });

  it('sets exit code 1 when a witness selection does not give every element it must', async () => {
    vi.doMock('../../performance/selection-memory/SelectionReadMeasure.ts', () => ({
      default: class {
        run(selection: string, _plan: object, expected: number): Promise<object> {
          return Promise.resolve({ selection, expected, selected: selection === 'edges most' ? expected - 1 : expected });
        }
      },
    }));
    const result = await run('selection-memory-witness.ts', ['500', '1']);
    expect(result.stdout).toContain('"selection":"edges most","expected":45,"selected":44');
    expect(result.exitCode).toBe(1);
  });

  it('measures every workload at 30,000 F1 patches when no argument names a size or a workload', async () => {
    const sizes: number[] = [];
    const measured: string[] = [];
    // The defaults would run the full ledger; stand in for the catalog and the runner, and record what the entry point asked of them.
    vi.doMock('../../performance/selection-cost/SelectionWorkloadCatalog.ts', () => ({
      selectionWorkloads: (count: number) => {
        sizes.push(count);
        return [{ name: 'f1' }, { name: 'edge-upsert' }];
      },
    }));
    vi.doMock('../../performance/selection-cost/SelectionCostRunner.ts', () => ({
      measureWorkload: (workload: { readonly name: string }) => {
        measured.push(workload.name);
        return Promise.resolve(cost(1, 1));
      },
    }));
    const result = await run('selection-write-cost.ts', []);
    expect(sizes).toEqual([30_000]);
    expect(measured).toEqual(['f1', 'edge-upsert']);
    // The stand-in runner returns one f1 cost per workload; the output still parses as a run.
    expect(JSON.parse(result.stdout)).toHaveLength(2);
  });

  it('sets exit code 1 when the witness exceeds its flush budget', async () => {
    // A budget of 0 staged records makes any fold exceed it; the session itself still flushes at its own default.
    vi.doMock('../../../src/domain/services/cone/ConeFoldSession.ts', async (importOriginal) => ({
      ...await importOriginal<typeof import('../../../src/domain/services/cone/ConeFoldSession.ts')>(), CONE_SESSION_FLUSH_RECORDS: 0,
    }));
    const result = await run('selection-memory-witness.ts', ['250', '1']);
    expect(result.stdout).toContain('"flushBudget":0');
    expect(result.exitCode).toBe(1);
  });

  it('refuses a witness run without arguments', async () => {
    await expect(run('selection-memory-witness.ts', [])).rejects.toThrow(/multiple of 250/);
  });

  it('refuses a witness size that is not a whole number of 250-dot patches', async () => {
    await expect(run('selection-memory-witness.ts', ['200', '1'])).rejects.toThrow(/multiple of 250/);
  });

  it('prints the directory records and bytes that one full read of the hub directory opens, per requested size', async () => {
    const result = await run('selection-read-cost.ts', ['1', '17']);
    const [small, large] = JSON.parse(result.stdout);
    expect(small).toEqual({ entries: 1, directoryRecords: 2, directoryBytes: expect.any(Number) });
    expect(large.entries).toBe(17);
    // More entries in the directory never open fewer records or fewer bytes.
    expect(large.directoryRecords).toBeGreaterThanOrEqual(small.directoryRecords);
    expect(large.directoryBytes).toBeGreaterThan(small.directoryBytes);
    expect(result.exitCode).toBeUndefined();
  });

  it('refuses a read-cost history whose fold is obstructed', async () => {
    // A fold result that is not ConeFolded stands in for an obstruction.
    vi.doMock('../../../src/domain/services/cone/ConeFold.ts', () => ({ default: { fold: () => Promise.resolve(null) } }));
    await expect(run('selection-read-cost.ts', ['1'])).rejects.toThrow(/was obstructed/);
  });
});
