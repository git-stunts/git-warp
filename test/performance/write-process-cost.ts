// SPIKE #1335 (not for merge): counts the Git processes and bytes of one Warp write at
// N writer chains, and attributes each process to its caller by stack.
//   bash scripts/run-in-docker.sh node test/performance/write-process-cost.ts 64 1024 4096
import childProcess from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import process from 'node:process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { intent } from '../../advanced.ts';
import '../helpers/runtimeHostCommitMessageCodecSetup.ts';
import * as fixture from '../helpers/WarpWriteFixture.ts';
import * as seeds from '../helpers/WriterChainSeed.ts';

type Spawned = { phase: string; args: string; frames: string[]; stdout: number; stdin: number };

Error.stackTraceLimit = 200;
const records: Spawned[] = [];
let phase: string | null = null;
const realSpawn = childProcess.spawn;

function srcFrames(stack: string): string[] {
  return stack.split('\n').slice(2).flatMap((line) => {
    const lib = /at (?:async )?(\S+) \(.*?node_modules\/@git-stunts\/git-cas\/(src\/[^:]+):(\d+):\d+\)/u.exec(line);
    if (lib !== null) {
      return [`cas:${lib[2]}:${lib[3]} ${lib[1]}`];
    }
    const match = /at (?:async )?(\S+) \(.*?\/app\/(src\/[^:]+):(\d+):\d+\)/u.exec(line) ?? /at (?:async )?.*?\/app\/(src\/[^:]+):(\d+):\d+/u.exec(line);
    if (match === null) {
      return [];
    }
    return match.length === 4 ? [`${match[2]}:${match[3]} ${match[1]}`] : [`${match[1]}:${match[2]}`];
  });
}

function countingSpawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = realSpawn(command, args, options);
  if (phase === null || command !== 'git') {
    return child;
  }
  const record: Spawned = { phase, args: args.filter((arg) => !arg.startsWith('-c') && !arg.includes('=')).slice(0, 2).join(' '), frames: srcFrames(new Error().stack ?? ''), stdout: 0, stdin: 0 };
  records.push(record);
  const out = child.stdout;
  if (out !== null) {
    const push = out.push.bind(out);
    out.push = (chunk: Buffer | null, encoding?: Parameters<typeof out.push>[1]): boolean => {
      record.stdout += chunk === null ? 0 : chunk.length;
      return push(chunk, encoding);
    };
  }
  const input = child.stdin;
  if (input !== null) {
    const write = input.write.bind(input);
    const end = input.end.bind(input);
    input.write = ((chunk: Buffer | string, ...rest: never[]) => { record.stdin += Buffer.byteLength(chunk); return write(chunk, ...rest); }) as typeof input.write;
    input.end = ((chunk?: Buffer | string, ...rest: never[]) => { if (chunk !== undefined && typeof chunk !== 'function') { record.stdin += Buffer.byteLength(chunk); } return end(chunk, ...rest); }) as typeof input.end;
  }
  return child;
}
childProcess.spawn = countingSpawn as typeof childProcess.spawn;
syncBuiltinESMExports();

/** Adapters that only carry a call to Git; attribution skips them. */
const GENERIC = /(GitTimelineHistoryAdapter|AlfredOperationPolicyAdapter|GitObservationSupportHost|ObservationObjectTypes|GitConeStoreHost|GitGraphAdapter|gitErrorClassification)\.ts/u;

function short(frame: string): string {
  const [where = '', fn = ''] = frame.split(' ');
  return `${where.replace(/^(cas:)?src\/.*\//u, '$1').replace(/\.[jt]s:\d+$/u, '')}${fn === '' ? '' : `.${fn.replace(/^.*\./u, '')}`}`;
}

/** The caller a record counts under: the innermost git-cas frame, the innermost non-generic src frame, and the innermost domain frame that asked. */
function callerOf(record: Spawned): string {
  const cas = record.frames.find((frame) => frame.startsWith('cas:') && !/GitRefAdapter|GitPersistence|Plumbing|ExecutionOrchestrator/u.test(frame));
  const app = record.frames.filter((frame) => !frame.startsWith('cas:'));
  const adapter = app.find((frame) => !GENERIC.test(frame));
  const domain = app.find((frame) => /^src\/(domain|application)\//u.test(frame));
  return `${cas === undefined ? '' : `${short(cas)} | `}${adapter === undefined ? 'plumbing-session' : short(adapter)} <- ${domain === undefined ? '-' : short(domain)}`;
}

/** Object IDs and sizes in the repository, to diff what a phase stored. */
let lastPath = '';
function objectSizes(path: string): Map<string, number> {
  lastPath = path;
  const listed = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { cwd: path, encoding: 'utf8', maxBuffer: 1 << 30 });
  return new Map(listed.trim().split('\n').map((line) => { const [oid = '', type = '', size = '0'] = line.split(' '); return [`${oid} ${type}`, Number(size)]; }));
}

function stored(before: Map<string, number>, after: Map<string, number>): Record<string, { objects: number; bytes: number }> {
  const out: Record<string, { objects: number; bytes: number }> = {};
  for (const [key, size] of after) {
    if (!before.has(key)) {
      const type = key.split(' ')[1] ?? '?';
      const slot = out[type] ?? { objects: 0, bytes: 0 };
      out[type] = { objects: slot.objects + 1, bytes: slot.bytes + size };
    }
  }
  const largest = [...after].filter(([key]) => !before.has(key)).sort((a, b) => b[1] - a[1]).slice(0, 4);
  out['largest'] = { objects: largest.length, bytes: 0, ...Object.fromEntries(largest.map(([key, size]) => {
    const [oid = '', type = ''] = key.split(' ');
    const head = execFileSync('git', ['cat-file', type, oid], { cwd: lastPath, maxBuffer: 1 << 30 }).subarray(0, 160).toString('latin1').replace(/[^\x20-\x7e]+/gu, '.');
    return [`${type} ${size}`, head];
  })) };
  return out;
}

function summary(name: string) {
  const mine = records.filter((record) => record.phase === name);
  const callers = new Map<string, { processes: number; stdout: number; stdin: number; commands: Map<string, number>; example: string[] }>();
  for (const record of mine) {
    const key = callerOf(record);
    const slot = callers.get(key) ?? { processes: 0, stdout: 0, stdin: 0, commands: new Map(), example: record.frames.slice(0, 40) };
    slot.processes += 1;
    slot.stdout += record.stdout;
    slot.stdin += record.stdin;
    slot.commands.set(record.args, (slot.commands.get(record.args) ?? 0) + 1);
    callers.set(key, slot);
  }
  return {
    processes: mine.length,
    stdout: mine.reduce((sum, record) => sum + record.stdout, 0),
    stdin: mine.reduce((sum, record) => sum + record.stdin, 0),
    callers: [...callers].sort((a, b) => b[1].processes - a[1].processes).map(([caller, slot]) => ({
      caller, processes: slot.processes, stdout: slot.stdout, stdin: slot.stdin,
      commands: Object.fromEntries([...slot.commands].sort((a, b) => b[1] - a[1])), example: slot.example,
    })),
  };
}

async function measured(name: string, path: string, run: () => Promise<void>) {
  const before = objectSizes(path);
  phase = name;
  try {
    await run();
  } finally {
    phase = null;
  }
  return { ...summary(name), stored: stored(before, objectSizes(path)) };
}

const sizes = process.argv.slice(2).map((arg) => Number.parseInt(arg, 10));
for (const writers of sizes) {
  const overrides = { writers: writers + 16 };
  const seed = await seeds.seedRepository(seeds.poolOf(writers - 1), overrides);
  const path = await seeds.copyOf(seed);
  const report: Record<string, unknown> = { writers, chains: seeds.writerChains(path) };
  let warp: Awaited<ReturnType<typeof fixture.open>> | null = null;
  report['open'] = await measured(`open-${writers}`, path, async () => { warp = await fixture.open(path, overrides); });
  for (const index of [1, 2]) {
    report[`write${index}`] = await measured(`write${index}-${writers}`, path, async () => {
      const receipt = await warp!.as(seeds.EXISTING_WRITER).execute(intent.node.add({ subject: `measured-${index}` }));
      report[`outcome${index}`] = seeds.outcome(receipt);
    });
  }
  report['close'] = await measured(`close-${writers}`, path, async () => { await warp!.close(); });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  await fixture.disposeWarpFixtures();
  await seeds.disposeWriterChainSeeds();
}
