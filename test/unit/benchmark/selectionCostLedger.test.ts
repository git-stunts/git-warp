import { describe, expect, it } from 'vitest';

import CostDisplacement, { NET_STOP_RATIO } from '../../performance/selection-cost/CostDisplacement.ts';
import SelectionCostLedger from '../../performance/selection-cost/SelectionCostLedger.ts';
import WorkloadCost, { nearestRank, type WorkloadRole } from '../../performance/selection-cost/WorkloadCost.ts';
import RootCost from '../../performance/selection-cost/RootCost.ts';
import WriteSample from '../../performance/selection-cost/WriteSample.ts';

const LIVE = 'selection:OrdinalBitmapBlock:live';
const IN = 'selection:OrdinalBitmapBlock:in';
const IN_PAGE = 'selection:SelectionDirectoryPage:in';

/** A cost of one write per sample whose categories are exactly `plane` and `nonPlane` bytes. */
function cost(workload: string, plane: number, nonPlane: number, role: WorkloadRole = 'representative'): WorkloadCost {
  const total = plane + nonPlane;
  return new WorkloadCost({
    workload, role, writes: 2_000, total, plane, nonPlane, p95: total, p99: total, max: total,
    categories: { [LIVE]: plane, node: nonPlane },
    directoryPages: { mean: 0, max: 0 }, latencyMs: { mean: 0, p99: 0, max: 0 }, operations: {}, roots: RootCost.zero().toJSON(),
  });
}

/** One measured write of the given bytes, directory pages, latency and operation. */
function sample(bytes: ReadonlyArray<readonly [string, number]>, directoryPages = 0, latencyMs = 0, operation: string | null = null): WriteSample {
  return new WriteSample({ bytes: new Map(bytes), directoryPages, latencyMs, operation });
}

/** The F1 numbers of the 2026-12-03 ruling on #816: main against S2. */
const F1_MAIN = cost('f1', 437.6, 6_082.9);
const F1_S2 = cost('f1', 1_590.7, 4_646.3);

describe('selection cost displacement ledger (#816)', () => {
  it('takes the nearest-rank percentile, and refuses an empty list or a fraction outside (0, 1]', () => {
    const hundred = Array.from({ length: 100 }, (_unused, index) => index + 1);
    expect([nearestRank(hundred, 0.95), nearestRank(hundred, 0.99), nearestRank(hundred, 1)]).toEqual([95, 99, 100]);
    expect(nearestRank([7], 0.95)).toBe(7);
    expect(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 0.95)).toBe(19);
    expect(() => nearestRank([], 0.5)).toThrow(/No item/);
    expect(() => nearestRank([1], 0)).toThrow(RangeError);
    expect(() => nearestRank([1], 1.5)).toThrow(RangeError);
  });

  it('measures the mean of each category, the plane split and the tail of the total write', () => {
    const writes = Array.from({ length: 100 }, (_unused, index) => sample([[LIVE, index + 1], ['node', 100], ['edge', 0]]));
    // Totals 101..200, then 1,100: the 96th of 101 is 196 and the 100th is 200.
    writes.push(sample([[IN, 1_000], ['node', 100]]));
    const measured = WorkloadCost.fromWrites('w', 'representative', writes);
    expect(measured.writes).toBe(101);
    expect(measured.plane).toBeCloseTo((5_050 + 1_000) / 101, 9);
    expect(measured.nonPlane).toBeCloseTo(100, 9);
    expect(measured.total).toBeCloseTo(measured.plane + measured.nonPlane, 9);
    expect([...measured.categories.keys()]).toEqual(['edge', 'node', IN, LIVE]);
    expect(measured.categories.get(IN)).toBeCloseTo(1_000 / 101, 9);
    expect([measured.p95, measured.p99, measured.max]).toEqual([196, 200, 1_100]);
    expect(() => WorkloadCost.fromWrites('w', 'representative', [])).toThrow(/measured no writes/);
  });

  it('measures the directory pages and the latency of each write apart from the bytes', () => {
    // 99 writes in their own blocks, then one newcomer that rewrites 10 directory pages.
    const writes = Array.from({ length: 99 }, (_unused, index) => sample([[IN, 100], ['edge', 50]], 0, index + 1));
    writes.push(sample([[IN, 100], [IN_PAGE, 3_000], ['edge', 50]], 10, 500));
    const measured = WorkloadCost.fromWrites('hub', 'worst-case', writes);
    expect(measured.directoryPages).toEqual({ mean: 0.1, max: 10 });
    expect(measured.latencyMs.mean).toBeCloseTo((4_950 + 500) / 100, 9);
    expect([measured.latencyMs.p99, measured.latencyMs.max]).toEqual([99, 500]);
    expect(measured.directoryBytes).toBeCloseTo(30, 9);
    expect(measured.blockBytes).toBeCloseTo(100, 9);
    expect(measured.plane).toBeCloseTo(measured.directoryBytes + measured.blockBytes, 9);
    expect(measured.windowTotal).toBeCloseTo(100 * 100 + 3_000 + 50 * 100, 6);
    expect(Object.isFrozen(measured.directoryPages) && Object.isFrozen(measured.latencyMs)).toBe(true);
  });

  it('refuses a write sample with a part page, a negative page count, or a negative or missing latency', () => {
    expect(() => sample([], 1.5)).toThrow(/whole number/);
    expect(() => sample([], -1)).toThrow(/whole number/);
    expect(() => sample([], 0, -0.5)).toThrow(/non-negative latency/);
    expect(() => sample([], 0, Number.NaN)).toThrow(/non-negative latency/);
    const kept = new Map([['node', 1]]);
    const written = new WriteSample({ bytes: kept, directoryPages: 2, latencyMs: 0, operation: null });
    kept.set('node', 9);
    expect(written.bytes.get('node')).toBe(1);
    expect(Object.isFrozen(written)).toBe(true);
  });

  it('refuses a cost whose parts do not add up, whose tail is unordered, or whose fields are malformed', () => {
    const fields = F1_MAIN.toJSON();
    expect(() => new WorkloadCost({ ...fields, total: fields.total + 1 })).toThrow(/do not add up/);
    expect(() => new WorkloadCost({ ...fields, plane: 0, nonPlane: fields.total })).toThrow(/do not add up/);
    expect(() => new WorkloadCost({ ...fields, categories: { node: fields.total } })).toThrow(/do not add up/);
    expect(() => new WorkloadCost({ ...fields, p95: fields.max + 1 })).toThrow(/not ordered/);
    expect(() => new WorkloadCost({ ...fields, latencyMs: { mean: 1, p99: 3, max: 2 } })).toThrow(/not ordered/);
    expect(() => new WorkloadCost({ ...fields, directoryPages: { mean: 2, max: 1 } })).toThrow(/not ordered/);
    expect(() => new WorkloadCost({ ...fields, directoryPages: { mean: 0, max: 0.5 } })).toThrow();
    expect(() => new WorkloadCost({ ...fields, writes: 0 })).toThrow();
    expect(() => new WorkloadCost({ ...fields, workload: '' })).toThrow();
    expect(Object.isFrozen(F1_MAIN)).toBe(true);
  });

  it('attributes the F1 displacement of the ruling: +1,153.1 plane, -1,436.6 non-plane, -283.5 net', () => {
    const entry = new CostDisplacement(F1_MAIN, F1_S2);
    expect(entry.addedPlane).toBeCloseTo(1_153.1, 9);
    expect(entry.eliminatedNonPlane).toBeCloseTo(1_436.6, 9);
    expect(entry.net).toBeCloseTo(-283.5, 9);
    expect(entry.net).toBeCloseTo(entry.addedPlane - entry.eliminatedNonPlane, 9);
    expect(entry.netRatio).toBeCloseTo(-283.5 / 6_520.5, 12);
    expect(entry.stops).toBe(false);
  });

  it('stops a representative workload only above the net stop ratio, and never a worst-case witness', () => {
    const base = cost('w', 100, 900);
    expect(new CostDisplacement(base, cost('w', 100 + 1_000 * NET_STOP_RATIO, 900)).stops).toBe(false);
    expect(new CostDisplacement(base, cost('w', 201, 900)).stops).toBe(true);
    expect(new CostDisplacement(cost('w', 100, 900, 'worst-case'), cost('w', 5_000, 900, 'worst-case')).stops).toBe(false);
  });

  it('refuses a baseline that does not match the candidate, or that writes nothing', () => {
    expect(() => new CostDisplacement(cost('a', 1, 1), cost('b', 1, 1))).toThrow(/no matched baseline/);
    expect(() => new CostDisplacement(cost('a', 1, 1), cost('a', 1, 1, 'worst-case'))).toThrow(/no matched baseline/);
    expect(() => new CostDisplacement(cost('a', 1, 1), new WorkloadCost({ ...cost('a', 1, 1).toJSON(), writes: 3 }))).toThrow(/no matched baseline/);
    expect(() => new CostDisplacement(cost('a', 0, 0), cost('a', 1, 1))).toThrow(/writes no bytes/);
  });

  it('judges every workload on its own, so an improvement elsewhere does not hide a regression', () => {
    const ledger = new SelectionCostLedger(
      [F1_MAIN, cost('margins', 100, 900), cost('hub', 10, 90, 'worst-case')],
      [cost('hub', 1_000, 90, 'worst-case'), F1_S2, cost('margins', 220, 900)],
    );
    expect(ledger.entries.map((entry) => entry.workload)).toEqual(['hub', 'f1', 'margins']);
    expect(ledger.stops.map((entry) => entry.workload)).toEqual(['margins']);
  });

  it('refuses runs that do not measure the same workloads once each', () => {
    expect(() => new SelectionCostLedger([F1_MAIN], [F1_S2, cost('margins', 1, 1)])).toThrow(/same workloads/);
    expect(() => new SelectionCostLedger([], [])).toThrow(/same workloads/);
    expect(() => new SelectionCostLedger([F1_MAIN], [cost('margins', 1, 1)])).toThrow(/no matched baseline/);
    expect(() => new SelectionCostLedger([F1_MAIN, F1_MAIN], [F1_S2, cost('x', 1, 1)])).toThrow(/more than once/);
  });

  it('reads both runs from JSON, and prints the displacement, the tail and the components', () => {
    const ledger = SelectionCostLedger.fromJson(JSON.stringify({ baseline: [F1_MAIN], candidate: [F1_S2] }));
    const text = ledger.markdown();
    expect(text).toContain('| f1 | representative | 6,520.5 | +1,153.1 | -1,436.6 | -283.5 | -4.35% | 6,237.0 | pass |');
    expect(text).toContain('| f1 | 2000 | 6,520.5 → 6,237.0 | 6,520.5 → 6,237.0 | 6,520.5 → 6,237.0 | 6,520.5 → 6,237.0 |');
    expect(text).toContain(`| f1 | ${LIVE} | 437.6 | 1,590.7 |`);
    expect(text).toContain('| f1 | node | 6,082.9 | 4,646.3 |');
    expect(() => SelectionCostLedger.fromJson(JSON.stringify({ baseline: [], candidate: [], extra: 1 }))).toThrow();
    expect(() => SelectionCostLedger.fromJson(JSON.stringify({ baseline: [{ ...F1_MAIN.toJSON(), extra: 1 }], candidate: [F1_S2] }))).toThrow();
  });

  it('prints a category that only one side wrote as 0.0 on the other', () => {
    const before = new WorkloadCost({ ...cost('w', 0, 100).toJSON(), categories: { adjacency: 40, node: 60 } });
    const after = new WorkloadCost({ ...cost('w', 30, 50).toJSON(), categories: { [IN]: 30, node: 50 } });
    const text = new SelectionCostLedger([before], [after]).markdown();
    expect(text).toContain('| w | adjacency | 40.0 | 0.0 |');
    expect(text).toContain(`| w | ${IN} | 0.0 | 30.0 |`);
  });

  it('prints a worst-case witness as a diagnostic, whatever its net', () => {
    const text = new SelectionCostLedger([cost('hub', 10, 90, 'worst-case')], [cost('hub', 1_000, 90, 'worst-case')]).markdown();
    expect(text).toContain('| +990.00% | 1,090.0 | diagnostic |');
  });

  it('prints directory reorganization apart from index blocks, with the window total and the latency', () => {
    const before = WorkloadCost.fromWrites('hub', 'worst-case', [sample([['edge', 200]], 0, 1.25)]);
    const after = WorkloadCost.fromWrites('hub', 'worst-case', [sample([[IN, 100], [IN_PAGE, 3_000], ['edge', 50]], 10, 2.5)]);
    const text = new SelectionCostLedger([before], [after]).markdown();
    expect(text).toContain('| hub | 0.00 → 10.00 | 0 → 10 | 0.0 → 3,000.0 | 0.0 → 100.0 | 200 → 3,150 | 1.250 → 2.500 | 1.250 → 2.500 | 1.250 → 2.500 |');
  });

  it('measures the mean write of each labelled operation apart from the aggregate', () => {
    const writes = [
      sample([['edge', 100]], 0, 0, 'readd'), sample([['edge', 300]], 0, 0, 'readd'), sample([['node', 50]], 0, 0, 'new-edge'), sample([['node', 7]]),
    ];
    const measured = WorkloadCost.fromWrites('upsert', 'representative', writes);
    expect(measured.operations).toEqual(new Map([['new-edge', { writes: 1, mean: 50 }], ['readd', { writes: 2, mean: 200 }]]));
    expect(measured.total).toBeCloseTo(457 / 4, 9);
    expect(measured.toJSON().operations).toEqual({ 'new-edge': { writes: 1, mean: 50 }, readd: { writes: 2, mean: 200 } });
    expect(WorkloadCost.fromWrites('w', 'representative', [sample([['node', 1]])]).operations.size).toBe(0);
    const fields = measured.toJSON();
    expect(() => new WorkloadCost({ ...fields, operations: { readd: { writes: 5, mean: 1 } } })).toThrow(/more operations/);
    expect(() => new WorkloadCost({ ...fields, operations: { readd: { writes: 0, mean: 1 } } })).toThrow();
  });

  it('prints the per-operation cost of both runs beside the aggregate', () => {
    const before = WorkloadCost.fromWrites('upsert', 'representative', [sample([['edge', 100]], 0, 0, 'readd'), sample([['node', 40]], 0, 0, 'node-property')]);
    const after = WorkloadCost.fromWrites('upsert', 'representative', [sample([['edge', 250]], 0, 0, 'readd'), sample([['node', 30]], 0, 0, 'node-property')]);
    const text = new SelectionCostLedger([before], [after]).markdown();
    expect(text).toContain('| upsert | node-property | 1 | 40.0 → 30.0 | -25.00% |');
    expect(text).toContain('| upsert | readd | 1 | 100.0 → 250.0 | +150.00% |');
    const plain = new SelectionCostLedger([cost('w', 1, 1)], [cost('w', 1, 1)]).markdown();
    expect(plain).not.toContain('Per operation');
    const unlabelled = WorkloadCost.fromWrites('upsert', 'representative', [sample([['edge', 100]]), sample([['node', 40]])]);
    expect(new SelectionCostLedger([unlabelled], [after]).markdown()).toContain('| upsert | readd | 1 | 0.0 → 250.0 | n/a |');
    expect(() => new WriteSample({ bytes: new Map(), directoryPages: 0, latencyMs: 0, operation: '' })).toThrow(/empty/);
  });

  it('counts directory roots in the directory bytes, and also apart from the leaves (#1292)', () => {
    const leaf = 'selection:SelectionDirectoryLeaf:in';
    const root = 'selection:SelectionDirectoryRoot:in';
    const measured = WorkloadCost.fromWrites('hub', 'worst-case', [sample([[IN, 100], [leaf, 40]]), sample([[IN, 100], [leaf, 40], [root, 600]])]);
    expect(measured.rootBytes).toBeCloseTo(300, 9);
    expect(measured.directoryBytes).toBeCloseTo(340, 9);
    expect(measured.blockBytes).toBeCloseTo(100, 9);
  });

  it('takes the mean of each root cost, and zero for no writes (#1292)', () => {
    const one = new RootCost({ written: 1, encodeMs: 0.5, hashMs: 0.25, read: 2, readBytes: 100 });
    const three = new RootCost({ written: 3, encodeMs: 1.5, hashMs: 0.75, read: 4, readBytes: 300 });
    expect(RootCost.mean([one, three]).toJSON()).toEqual({ written: 2, encodeMs: 1, hashMs: 0.5, read: 3, readBytes: 200 });
    expect(RootCost.mean([]).toJSON()).toEqual(RootCost.zero().toJSON());
  });

  it('prints a stopping workload as stop', () => {
    const text = new SelectionCostLedger([cost('w', 100, 900)], [cost('w', 300, 900)]).markdown();
    expect(text).toContain('| w | representative | 1,000.0 | +200.0 | 0.0 | +200.0 | +20.00% | 1,200.0 | stop |');
  });
});
