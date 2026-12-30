import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GitStorage,
  IndeterminateWriteReceipt,
  RetainedWriteReceipt,
  UnpublishedWriteReceipt,
  Warp,
  WarpAccessDenied,
  WarpAccessPort,
  ReadBudget,
  WarpAddress,
  WarpReadGrant,
  WarpWriteGrant,
} from '../../index.ts';
import type { WriteReceipt, WarpOpenOptions, WarpReadRequest, WarpWriteRequest } from '../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveWarpStorage } from '../../src/application/WarpStorageRegistry.ts';
import { overrideWarpComposition, type WarpCompositionOverrideOptions } from '../../testing.ts';
import { composeWarpWrites, type WarpWrites } from '../../src/application/WarpWriteComposition.ts';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import { buildWriteAttemptsPrefix } from '../../src/domain/utils/WriteAttemptRefLayout.ts';
import type ObservationReceiptCore from '../../src/domain/services/custody/ObservationReceiptCore.ts';
import { textDecode } from '../../src/domain/utils/bytes.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import { openRuntimeHostProduct, type RuntimeHostProduct } from '../../src/domain/warp/RuntimeHostProduct.ts';
import CustodyIndeterminate from '../../src/domain/services/custody/CustodyIndeterminate.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';

export const GRAPH = 'todos';
const BUDGET = { records: 1024, bytes: 1024 * 1024, work: 50_000 };

/** Grants every writer but those in `denied`, which a test may change between calls. */
export class TestAccess extends WarpAccessPort {
  readonly requests: WarpWriteRequest[] = [];
  readonly denied: Set<string>;

  constructor(denied: Iterable<string> = []) {
    super();
    this.denied = new Set(denied);
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    return Promise.resolve(this.denied.has(request.observer.subject)
      ? new WarpAccessDenied('this observer may not read')
      : new WarpReadGrant({ authority: `test:${request.observer.toString()}`, budget: request.budget ?? ReadBudget.of({ records: 64, bytes: 4096, work: 64 }) }));
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant | WarpAccessDenied> {
    this.requests.push(request);
    return Promise.resolve(this.denied.has(request.writer)
      ? new WarpAccessDenied('this writer may not write')
      : new WarpWriteGrant({ authority: `test:${request.writer}`, budget: BUDGET }));
  }
}

const directories: string[] = [];
const opened = new Map<string, Warp[]>();

/** Closes every Warp and removes every repository this fixture made. */
export async function disposeWarpFixtures(): Promise<void> {
  await Promise.all([...opened.keys()].map(closeRepositoryWarps));
  await Promise.all(directories.splice(0).map(async (path) => await rm(path, { recursive: true, force: true })));
}

/** Runs Git. Its stderr stays out of the test log; a failed call carries it in the thrown error. */
export function git(path: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: path, encoding: 'utf8', stdio: 'pipe' }).trim();
}

export async function repository(): Promise<string> {
  const { path } = await seedRepository(() => Promise.resolve());
  directories.push(path);
  return path;
}

/** Builds a closed seed repository that the caller owns after a successful build. */
export async function seedRepository<T>(build: (path: string) => Promise<T>): Promise<{ readonly path: string; readonly seeded: T }> {
  const path = await mkdtemp(join(tmpdir(), 'warp-writes-'));
  try {
    git(path, ['init', '--quiet']);
    git(path, ['config', 'user.name', 'Warp test']);
    git(path, ['config', 'user.email', 'warp@example.invalid']);
    const seeded = await build(path);
    await closeRepositoryWarps(path);
    return { path, seeded };
  } catch (cause) {
    const failures = [cause];
    await closeRepositoryWarps(path).catch((error) => { failures.push(error); });
    await rm(path, { recursive: true, force: true }).catch((error) => { failures.push(error); });
    if (failures.length > 1) {
      throw new AggregateError(failures, 'Failed to clean up a seed repository', { cause });
    }
    throw cause;
  }
}

async function closeRepositoryWarps(path: string): Promise<void> {
  const warps = opened.get(path) ?? [];
  opened.delete(path);
  for (const result of await Promise.allSettled(warps.map((warp) => warp.close()))) {
    if (result.status === 'rejected') {
      throw result.reason;
    }
  }
}

/** A copy of the closed repository at `seed`, removed with the rest, so a test changes only its own copy (#1341). */
export async function copiedRepository(seed: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'warp-writes-'));
  directories.push(path);
  await cp(seed, path, { recursive: true });
  return path;
}

/** The instant every fixture Warp reads unless a test injects its own clock, so no test depends on real time. */
export const FIXED_NOW = 1_000_000;

/** Gives Warps opened with `access` the fixed clock, under any overrides a test supplies. */
export function overrideWithFixedClock(access: WarpAccessPort, overrides: WarpCompositionOverrideOptions = {}): void {
  overrideWarpComposition(access, { clock: () => FIXED_NOW, ...overrides });
}

export async function open(
  path: string,
  overrides: WarpCompositionOverrideOptions = {},
  access: WarpAccessPort = new TestAccess(),
  options: WarpOpenOptions = {},
): Promise<Warp> {
  overrideWithFixedClock(access, overrides);
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(path), GRAPH), access, options);
  const warps = opened.get(path) ?? [];
  warps.push(warp);
  opened.set(path, warps);
  return warp;
}

/** Composes a write path directly, on the fixed clock, for tests that inspect custody. */
export async function composed(path: string, access: WarpAccessPort = new TestAccess()): Promise<WarpWrites> {
  overrideWithFixedClock(access);
  return await composeWarpWrites({ address: WarpAddress.of(GitStorage.at(path), GRAPH), access, logger: undefined });
}

/** An attempt id no writer has used, so asking about it only opens the write path. */
const UNUSED_ATTEMPT = '0'.repeat(32);

/** Opens a Warp and makes its first granted operation, which opens custody and sweeps (#1078). */
export async function openSwept(path: string, overrides: WarpCompositionOverrideOptions = {}): Promise<Warp> {
  const warp = await open(path, overrides);
  if (await warp.as('sweeper').reconcile(UNUSED_ATTEMPT) !== null) {
    throw new Error('An unused attempt had an answer');
  }
  return warp;
}

function narrowed<T extends object>(receipt: WriteReceipt | null, type: new (...args: never[]) => T): T {
  if (!(receipt instanceof type)) {
    throw new Error(`Expected ${type.name}, got ${JSON.stringify(receipt)}`);
  }
  return receipt;
}

export function retained(receipt: WriteReceipt | null): RetainedWriteReceipt {
  return narrowed(receipt, RetainedWriteReceipt);
}

export function unpublished(receipt: WriteReceipt | null): UnpublishedWriteReceipt {
  return narrowed(receipt, UnpublishedWriteReceipt);
}

export function indeterminate(receipt: WriteReceipt | null): IndeterminateWriteReceipt {
  return narrowed(receipt, IndeterminateWriteReceipt);
}

export function tip(path: string, writer: string): string | null {
  const listed = git(path, ['for-each-ref', '--format=%(objectname)', buildWriterRef(GRAPH, writer)]);
  return listed === '' ? null : listed;
}

/** Custody that answers one step as a crash would, leaving the attempt for a later sweep. */
export function crashingAt(step: string): (custody: ObservationCustodyPort) => ObservationCustodyPort {
  return (custody) => new Proxy(custody, {
    get(target: ObservationCustodyPort, name: string | symbol) {
      if (name === step) {
        return () => Promise.resolve(new CustodyIndeterminate(new Error('crash')));
      }
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function attemptRefs(path: string): string[] {
  const listed = git(path, ['for-each-ref', '--format=%(refname)', buildWriteAttemptsPrefix(GRAPH)]);
  return listed === '' ? [] : listed.split('\n');
}

type Patch = Parameters<Parameters<RuntimeHostProduct['patch']>[0]>[0];

/** A write by another writer this Warp never observed, through the legacy patch path, which records no causality. */
export async function unseen(path: string, writer: string, build: (patch: Patch) => void): Promise<void> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const binding = resolveWarpStorage(storage);
    const product = await openRuntimeHostProduct({
      persistence: binding.history, runtimeStorage: binding.runtimeStorage, graphName: GRAPH, writerId: writer,
      codec: ports.codec, crypto: ports.crypto, trustCrypto: ports.trustCrypto, commitMessageCodec: ports.commitMessageCodec,
    });
    await product.materialize();
    await product.patch(build);
  } finally {
    await storage.close();
  }
}

/** Reads the graph through the legacy whole-state path, which #1052 replaces. */
async function withReader<T>(path: string, read: (reader: RuntimeHostProduct) => Promise<T>, graphName = GRAPH): Promise<T> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const binding = resolveWarpStorage(storage);
    return await read(await openRuntimeHostProduct({
      persistence: binding.history, runtimeStorage: binding.runtimeStorage, graphName, writerId: 'test-reader',
      codec: ports.codec, crypto: ports.crypto, trustCrypto: ports.trustCrypto, commitMessageCodec: ports.commitMessageCodec,
    }));
  } finally {
    await storage.close();
  }
}

export async function materialized(path: string): Promise<{ nodes: string[]; edges: string[] }> {
  return await withReader(path, async (reader) => {
    await reader.materialize();
    return {
      nodes: (await reader.getNodes()).sort(),
      edges: (await reader.getEdges()).map(({ from, to, label }) => `${from}>${to}:${label}`).sort(),
    };
  });
}

/** Materializes every writer chain and records a checkpoint, as `git warp repair --action materialization` does. */
export async function checkpointed(path: string): Promise<void> {
  await withReader(path, async (reader) => {
    await reader.materialize();
    await reader.createCheckpoint();
  });
}

export async function nodeProperties(path: string, nodeId: string): ReturnType<RuntimeHostProduct['getNodeProps']> {
  return await withReader(path, async (reader) => {
    await reader.materialize();
    return await reader.getNodeProps(nodeId);
  });
}

/** Every add dot each writer's chain issued, as `writer:counter`. */
export async function addDots(path: string, writers: readonly string[]): Promise<string[]> {
  return await withReader(path, async (reader) => {
    const dots: string[] = [];
    for (const writer of writers) {
      for (const { patch } of await reader.getWriterPatches(writer)) {
        for (const op of patch.ops) {
          if (op instanceof NodeAdd || op instanceof EdgeAdd) {
            dots.push(`${op.dot.writerId}:${op.dot.counter}`);
          }
        }
      }
    }
    return dots;
  });
}

/**
 * The `races` text a receipt core binds, cut from its canonical outcome without decoding it:
 * outcome keys are sorted, so `races` is followed by `version`.
 */
export function boundRaces(core: ObservationReceiptCore): string {
  const text = textDecode(core.outcome());
  const start = text.indexOf('"races":');
  return start === -1 ? 'no races bound' : text.slice(start + '"races":'.length, text.indexOf(',"version":', start));
}

/** Seeds a stored strand at the current frontier using the existing strand producer. */
export async function storedStrand(path: string, name: string): Promise<string> {
  return await withReader(path, async host => (await host.createStrand({ strandId: name })).strandId);
}

/** Runs a strand management operation on the fixture repository, in the fixture graph unless the test names another. */
export async function withStrandHost<T>(path: string, run: (host: RuntimeHostProduct) => Promise<T>, graphName = GRAPH): Promise<T> {
  return await withReader(path, run, graphName);
}
