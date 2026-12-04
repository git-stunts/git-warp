import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { intent } from '../../advanced.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';
import KillingObservationCustody, { KILL_POINTS, type KillPoint } from '../helpers/KillingObservationCustody.ts';
import { open } from '../helpers/WarpWriteFixture.ts';
import WholeStateTraps from '../helpers/WholeStateTraps.ts';
import WriteReceiptSummary from '../helpers/WriteReceiptSummary.ts';

/**
 * One real writer process for the #1077 witnesses. Arguments: the repository path, the writer,
 * the kill point (`armed`, `published`, `settled`, or `none`), whether to wait on a barrier, and
 * the subjects to add, one write each. It arms the whole-state traps, opens a `Warp`, prints
 * `ready`, waits for a line on stdin when told to, sweeps through its first granted operation, then
 * writes. With no subjects it only sweeps. Each line it prints is one JSON event. At its kill point
 * it prints `killed` with the attempt and sends itself SIGKILL; a sweep never reaches the hook.
 */
const [path = '', writer = '', killText = 'none', barrier = 'no', ...subjects] = process.argv.slice(2);
const UNUSED_ATTEMPT = '0'.repeat(32);

function emit(event: object): void {
  writeSync(1, `${JSON.stringify(event)}\n`);
}

function killPoint(text: string): KillPoint | null {
  return KILL_POINTS.find((point) => point === text) ?? null;
}

function die(point: KillPoint, attempt: string): never {
  emit({ event: 'killed', point, attempt });
  process.kill(process.pid, 'SIGKILL');
  throw new Error('SIGKILL did not end the process');
}

async function nextLine(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  await once(lines, 'line');
  lines.close();
}

const traps = WholeStateTraps.arm();
const point = killPoint(killText);
const killers: KillingObservationCustody[] = [];
const wrapCustody = (custody: ObservationCustodyPort): ObservationCustodyPort => {
  if (point === null) {
    return custody;
  }
  const killer = new KillingObservationCustody(custody, { point, death: die });
  killers.push(killer);
  return killer;
};
const warp = await open(path, { wrapCustody });
emit({ event: 'ready' });
if (barrier === 'barrier') {
  await nextLine();
}
if (await warp.as('sweeper').reconcile(UNUSED_ATTEMPT) !== null) {
  throw new Error('An unused attempt had an answer');
}
for (const killer of killers) {
  killer.enable();
}
for (const subject of subjects) {
  const receipt = await warp.as(writer).execute(intent.node.add({ subject }));
  emit({ event: 'receipt', subject, ...WriteReceiptSummary.of(receipt).plain() });
}
await warp.close();
emit({ event: 'done', hits: traps.hits });
