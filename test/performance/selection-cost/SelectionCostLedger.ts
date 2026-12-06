import { z } from 'zod';
import CostDisplacement, { NET_STOP_RATIO } from './CostDisplacement.ts';
import WorkloadCost, { WORKLOAD_COST_WIRE } from './WorkloadCost.ts';

const RUNS_WIRE = z.object({ baseline: WORKLOAD_COST_WIRE.array(), candidate: WORKLOAD_COST_WIRE.array() }).strict();

function bytes(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function signed(value: number): string {
  if (value === 0) {
    return bytes(0);
  }
  return `${value > 0 ? '+' : ''}${bytes(value)}`;
}

function percent(ratio: number): string {
  return `${ratio > 0 ? '+' : ''}${(ratio * 100).toFixed(2)}%`;
}

/**
 * The cost displacement ledger of #816: one CostDisplacement per workload,
 * each candidate matched to the baseline of the same workload. Every
 * workload is judged on its own, so an improvement in one cannot hide a
 * regression in another.
 */
export default class SelectionCostLedger {
  readonly entries: readonly CostDisplacement[];

  constructor(baseline: readonly WorkloadCost[], candidate: readonly WorkloadCost[]) {
    const byName = new Map(baseline.map((cost) => [cost.workload, cost]));
    if (byName.size !== baseline.length || new Set(candidate.map((cost) => cost.workload)).size !== candidate.length) {
      throw new RangeError('A cost run names a workload more than once');
    }
    if (candidate.length === 0 || candidate.length !== baseline.length) {
      throw new RangeError('The baseline and candidate runs must measure the same workloads');
    }
    this.entries = Object.freeze(candidate.map((cost) => {
      const matched = byName.get(cost.workload);
      if (matched === undefined) {
        throw new RangeError(`Workload ${cost.workload} has no matched baseline`);
      }
      return new CostDisplacement(matched, cost);
    }));
    Object.freeze(this);
  }

  /** The ledger of a baseline run and a candidate run, given as one JSON object `{"baseline": [...], "candidate": [...]}`. */
  static fromJson(text: string): SelectionCostLedger {
    const runs = RUNS_WIRE.parse(JSON.parse(text));
    return new SelectionCostLedger(
      runs.baseline.map((fields) => new WorkloadCost(fields)),
      runs.candidate.map((fields) => new WorkloadCost(fields)),
    );
  }

  /** The representative workloads whose net regression stops the slice. */
  get stops(): readonly CostDisplacement[] {
    return this.entries.filter((entry) => entry.stops);
  }

  /** The ledger as Markdown tables: the displacement, then the tail write beside the mean. */
  markdown(): string {
    const ledger = this.entries.map((entry) => `| ${entry.workload} | ${entry.candidate.role} | ${bytes(entry.baseline.total)} | `
      + `${signed(entry.addedPlane)} | ${signed(-entry.eliminatedNonPlane)} | ${signed(entry.net)} | ${percent(entry.netRatio)} | `
      + `${bytes(entry.candidate.total)} | ${rule(entry)} |`);
    const tail = this.entries.map((entry) => `| ${entry.workload} | ${String(entry.candidate.writes)} | `
      + `${bytes(entry.baseline.total)} → ${bytes(entry.candidate.total)} | ${bytes(entry.baseline.p95)} → ${bytes(entry.candidate.p95)} | `
      + `${bytes(entry.baseline.p99)} → ${bytes(entry.candidate.p99)} | ${bytes(entry.baseline.max)} → ${bytes(entry.candidate.max)} |`);
    return [
      `Cost displacement, bytes per write (stop: a representative workload's net above +${String(NET_STOP_RATIO * 100)}%)`,
      '',
      '| Workload | Role | Baseline write | Added plane | Eliminated non-plane | Net | Net % | Candidate write | Rule |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
      ...ledger,
      '',
      'Write cost, mean and tail, baseline → candidate (bytes per write)',
      '',
      '| Workload | Writes | Mean | p95 | p99 | Max |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
      ...tail,
      '',
      'Directory reorganization apart from index blocks, baseline → candidate (per write, except the window total)',
      '',
      '| Workload | Directory pages, mean | Directory pages, max | Directory bytes | Index block bytes | Window total bytes '
        + '| Latency ms, mean | Latency ms, p99 | Latency ms, max |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...this.entries.map((entry) => reorganization(entry)),
      '',
      'Directory roots apart from leaves (#1292), baseline → candidate where both sides have them (per write)',
      '',
      '| Workload | Leaf bytes | Root bytes | Root records written | Root serialization ms | Root key hashing ms | Root records read | Root bytes read |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...this.entries.map((entry) => rootCosts(entry)),
      '',
      ...perOperation(this.entries),
      'Components, bytes per write, baseline → candidate (diagnostics only)',
      '',
      '| Workload | Category | Baseline | Candidate |',
      '| --- | --- | ---: | ---: |',
      ...this.entries.flatMap((entry) => components(entry)),
      '',
    ].join('\n');
  }
}

/** A worst-case witness is a diagnostic; a representative workload passes or stops. */
function rule(entry: CostDisplacement): string {
  if (entry.candidate.role === 'worst-case') {
    return 'diagnostic';
  }
  return entry.stops ? 'stop' : 'pass';
}

/** One figure of both sides, `baseline → candidate`, in the given format. */
function pair(entry: CostDisplacement, figure: (cost: WorkloadCost) => number, format: (value: number) => string): string {
  return `${format(figure(entry.baseline))} → ${format(figure(entry.candidate))}`;
}

const fixed = (digits: number) => (value: number): string => value.toFixed(digits);
const whole = (value: number): string => Math.round(value).toLocaleString('en-US');

/** Directory pages rewritten, directory bytes and index block bytes as separate figures, with the window total and the latency. */
function reorganization(entry: CostDisplacement): string {
  return [
    entry.workload,
    pair(entry, (cost) => cost.directoryPages.mean, fixed(2)),
    pair(entry, (cost) => cost.directoryPages.max, whole),
    pair(entry, (cost) => cost.directoryBytes, bytes),
    pair(entry, (cost) => cost.blockBytes, bytes),
    pair(entry, (cost) => cost.windowTotal, whole),
    pair(entry, (cost) => cost.latencyMs.mean, fixed(3)),
    pair(entry, (cost) => cost.latencyMs.p99, fixed(3)),
    pair(entry, (cost) => cost.latencyMs.max, fixed(3)),
  ].reduce((row, cell) => `${row} ${cell} |`, '|');
}

/**
 * The directory-root costs apart from leaf costs (#1292): the bytes of
 * leaves and of roots, and the root records published, serialized, hashed
 * and read. A layout before #1292 stores pages and has no roots, so its leaf
 * bytes are its page bytes and its root figures are zero.
 */
function rootCosts(entry: CostDisplacement): string {
  const { roots } = entry.candidate;
  return [
    entry.workload,
    pair(entry, (cost) => cost.directoryBytes - cost.rootBytes, bytes),
    pair(entry, (cost) => cost.rootBytes, bytes),
    fixed(3)(roots.written),
    fixed(4)(roots.encodeMs),
    fixed(4)(roots.hashMs),
    fixed(3)(roots.read),
    bytes(roots.readBytes),
  ].reduce((row, cell) => `${row} ${cell} |`, '|');
}

/** The mean write of each labelled operation, baseline → candidate, for the workloads that label operations; nothing when none does. */
function perOperation(entries: readonly CostDisplacement[]): string[] {
  const rows = entries.flatMap((entry) => [...entry.candidate.operations].map(([name, operation]) => {
    const before = entry.baseline.operations.get(name)?.mean ?? 0;
    const change = before === 0 ? 'n/a' : percent((operation.mean - before) / before);
    return `| ${entry.workload} | ${name} | ${String(operation.writes)} | ${bytes(before)} → ${bytes(operation.mean)} | ${change} |`;
  }));
  if (rows.length === 0) {
    return [];
  }
  return [
    'Per operation, mean bytes per write, baseline → candidate',
    '',
    '| Workload | Operation | Writes | Mean write | Change |',
    '| --- | --- | ---: | ---: | ---: |',
    ...rows,
    '',
  ];
}

function components(entry: CostDisplacement): string[] {
  const names = [...new Set([...entry.baseline.categories.keys(), ...entry.candidate.categories.keys()])].sort();
  return names.map((name) => `| ${entry.workload} | ${name} | ${bytes(entry.baseline.categories.get(name) ?? 0)} | `
    + `${bytes(entry.candidate.categories.get(name) ?? 0)} |`);
}
