// Prints the #816 cost displacement ledger of a baseline run and a candidate
// run of test/performance/selection-write-cost.ts. It reads one JSON object
// `{"baseline": [...], "candidate": [...]}` on standard input, prints the
// ledger as Markdown, and exits 1 when a representative workload's net
// regression exceeds the stop ratio. scripts/RunSelectionCostLedger.sh runs it.
import { text } from 'node:stream/consumers';
import process from 'node:process';
import SelectionCostLedger from './selection-cost/SelectionCostLedger.ts';

const ledger = SelectionCostLedger.fromJson(await text(process.stdin));
process.stdout.write(ledger.markdown());
for (const entry of ledger.stops) {
  process.stdout.write(`STOP: ${entry.workload} regresses the net write by ${(entry.netRatio * 100).toFixed(2)}%\n`);
}
process.exitCode = ledger.stops.length === 0 ? 0 : 1;
