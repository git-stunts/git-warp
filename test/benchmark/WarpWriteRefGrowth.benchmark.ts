import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../advanced.ts';
import MeteredObservationCustody, { type MeteredTransition } from '../helpers/MeteredObservationCustody.ts';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import { GRAPH, disposeWarpFixtures, open, repository, retained } from '../helpers/WarpWriteFixture.ts';
import { logEnvironment } from './benchmarkUtils.ts';

/**
 * #1077 measurement: ref growth and the per-write latency profile of `Warp.execute`. One writer
 * writes WARP_WRITE_GROWTH_WRITES single-node writes to one repository (default 1,000; the issue's
 * measurement is 100,000). At each sample point it prints, as one JSON line, the refs by family,
 * Git's object counts and bytes, and the latency of the writes since the last sample: total, each
 * custody transition, and the rest of the write path. WARP_WRITE_GROWTH_REPACK_EVERY, when set,
 * runs `git gc --prune=now` every that many writes, so a long run stays inside the 4 GiB project
 * test-data budget; it packs refs too, and the ref counts are the same either way. The only
 * assertion is a positive control: every write is retained.
 */
const WRITES = Number(process.env['WARP_WRITE_GROWTH_WRITES'] ?? '1000');
const REPACK_EVERY = Number(process.env['WARP_WRITE_GROWTH_REPACK_EVERY'] ?? '0');
const TIMEOUT_MS = Number(process.env['WARP_WRITE_GROWTH_TIMEOUT_MS'] ?? '3600000');
const PHASES: readonly MeteredTransition[] = ['reserve', 'prepare', 'arm', 'settle'];
const PERCENTILES = [50, 90, 99] as const;

afterEach(async () => {
  await disposeWarpFixtures();
});

function git(path: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: path, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 }).trim();
}

/** Every ref, counted by its first four path segments, so each family of refs is one line. */
function refFamilies(path: string): Record<string, number> {
  const families: Record<string, number> = {};
  for (const ref of git(path, ['for-each-ref', '--format=%(refname)']).split('\n').filter((line) => line !== '')) {
    const family = ref.split('/').slice(0, 4).join('/');
    families[family] = (families[family] ?? 0) + 1;
  }
  return families;
}

/** `git count-objects -v`, as numbers: loose count and KiB, packed count and KiB. */
function objectCounts(path: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of git(path, ['count-objects', '-v']).split('\n')) {
    const [key = '', value = ''] = line.split(': ');
    counts[key] = Number(value);
  }
  return counts;
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

function summary(samples: readonly number[]): Record<string, number> {
  const sorted = [...samples].sort((left, right) => left - right);
  const result: Record<string, number> = { mean: sorted.reduce((sum, value) => sum + value, 0) / Math.max(1, sorted.length) };
  for (const p of PERCENTILES) {
    result[`p${String(p)}`] = percentile(sorted, p);
  }
  result['max'] = sorted.at(-1) ?? 0;
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, Math.round(value * 100) / 100]));
}

/** Sample points: 1, 10, 100, 1,000, then every 10,000 writes, and the last write. */
function isSample(write: number): boolean {
  return write === WRITES || write === 1 || write === 10 || write === 100 || write === 1000 || write % 10_000 === 0;
}

describe('Warp write ref growth and latency profile (#1077)', () => {
  it(`writes ${String(WRITES)} single-node writes and reports refs, objects and latency`, { timeout: TIMEOUT_MS }, async () => {
    logEnvironment();
    const path = await repository();
    const phase = new Map<MeteredTransition, number>();
    const started = new Map<MeteredTransition, number>();
    const warp = await open(path, {
      wrapCustody: (custody) => new MeteredObservationCustody(custody, (transition, side) => {
        if (side === 'before') {
          started.set(transition, performance.now());
        } else {
          phase.set(transition, (phase.get(transition) ?? 0) + performance.now() - (started.get(transition) ?? 0));
        }
      }),
    });
    const window: { total: number[]; rest: number[]; phases: Map<MeteredTransition, number[]> } = { total: [], rest: [], phases: new Map() };
    let peakKiB = 0;

    for (let write = 1; write <= WRITES; write += 1) {
      phase.clear();
      const before = performance.now();
      retained(await warp.as('alice').execute(intent.node.add({ subject: `n:${String(write)}` })));
      const total = performance.now() - before;
      const custody = PHASES.reduce((sum, name) => sum + (phase.get(name) ?? 0), 0);
      window.total.push(total);
      window.rest.push(total - custody);
      for (const name of PHASES) {
        window.phases.set(name, [...(window.phases.get(name) ?? []), phase.get(name) ?? 0]);
      }
      if (REPACK_EVERY > 0 && write % REPACK_EVERY === 0) {
        // Safe here: this one process writes in sequence, so no write is in flight. It also packs refs.
        git(path, ['gc', '--prune=now', '--quiet']);
      }
      if (isSample(write)) {
        const objects = objectCounts(path);
        peakKiB = Math.max(peakKiB, (objects['size'] ?? 0) + (objects['size-pack'] ?? 0));
        console.log(JSON.stringify({
          write, refs: refFamilies(path), objects, peakKiB,
          latencyMs: {
            writes: window.total.length, total: summary(window.total), rest: summary(window.rest),
            ...Object.fromEntries(PHASES.map((name) => [name, summary(window.phases.get(name) ?? [])])),
          },
        }));
        window.total = [];
        window.rest = [];
        window.phases = new Map();
      }
    }
    await warp.close();

    expect(Number(git(path, ['rev-list', '--count', buildWriterRef(GRAPH, 'alice')]))).toBe(WRITES);
  });
});
