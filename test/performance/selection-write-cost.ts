// Measures the bytes each folded patch writes, by record category, on every
// workload of the #816 cost displacement ledger, and prints them as JSON.
//
// It reads only what every cone layout since the liveness plane has, so the
// same command measures a baseline checkout and a candidate checkout.
// scripts/RunSelectionCostLedger.sh runs it on both and prints the ledger.
// Run one side alone in Docker:
//   bash scripts/run-in-docker.sh node test/performance/selection-write-cost.ts [f1 patches] [workload ...]
import process from 'node:process';
import { measureWorkload } from './selection-cost/SelectionCostRunner.ts';
import { selectionWorkloads } from './selection-cost/SelectionWorkloadCatalog.ts';
import type WorkloadCost from './selection-cost/WorkloadCost.ts';

const [count, ...names] = process.argv.slice(2);
const workloads = selectionWorkloads(Number.parseInt(count ?? '30000', 10))
  .filter((workload) => names.length === 0 || names.includes(workload.name));
const costs: WorkloadCost[] = [];
for (const workload of workloads) {
  // eslint-disable-next-line no-restricted-syntax -- benchmark measurement: the ledger reports write latency; time decides no assertion
  costs.push(await measureWorkload(workload, () => performance.now()));
}
process.stdout.write(`${JSON.stringify(costs, null, 2)}\n`);
