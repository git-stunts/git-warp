import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  GitStorage,
  LoggerPort,
  ObserverIdentity,
  Optic,
  Purpose,
  ReadBudget,
  TraversalAperture,
  TraversalDirection,
  Warp,
  WarpReadGrant,
  WarpTraversalReadGrant,
  WarpWriteGrant,
  type LogFields,
  type WarpLocalOptions,
} from '../../../index.ts';
import WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import WarpWriteRequest from '../../../src/domain/api/WarpWriteRequest.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import WriteOutcomeRetention, {
  WRITE_OUTCOME_BYTES,
  WRITE_OUTCOME_RECORDS,
} from '../../../src/domain/services/write/WriteOutcomeRetention.ts';
import { MAX_CBOR_DECODE_BYTES } from '../../../src/infrastructure/codecs/CborCodec.ts';
import {
  FALLBACK_GIT_EMAIL,
  FALLBACK_GIT_NAME,
  resolveCommitIdentityEnv,
} from '../../../src/infrastructure/adapters/GitIdentityFallback.ts';
import LocalWarpAccessAdapter, {
  DEFAULT_LOCAL_READ_BUDGET,
  DEFAULT_LOCAL_WRITE_BUDGET,
  LOCAL_PROCESS_AUTHORITY,
} from '../../../src/infrastructure/adapters/LocalWarpAccessAdapter.ts';
import { parseWarpLocalOptions } from '../../../src/application/WarpLocalOptions.ts';
import { disposeWarpFixtures, open, repository } from '../../helpers/WarpWriteFixture.ts';

class SilentLogger extends LoggerPort {
  override debug(): void {}
  override info(): void {}
  override warn(): void {}
  override error(): void {}
  override child(_context: LogFields): LoggerPort {
    return this;
  }
}

const tempDirs: string[] = [];

afterEach(async () => {
  await disposeWarpFixtures();
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })),
  );
});

async function tempDirectory(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('WarpLocalOptions validation (#1454)', () => {
  it('accepts omitted, empty, null-prototype, and fully populated local options', () => {
    const bare = Object.assign(Object.create(null), {
      at: '.',
      retention: { maxTransitions: 4 },
    }) as WarpLocalOptions;

    const defaults = parseWarpLocalOptions('tasks');
    expect(defaults.address.name).toBe('tasks');
    expect(defaults.readBudget).toEqual(DEFAULT_LOCAL_READ_BUDGET);
    expect(defaults.writeBudget).toEqual(DEFAULT_LOCAL_WRITE_BUDGET);
    expect(defaults.retention).toBeUndefined();
    expect(defaults.logger).toBeUndefined();

    const empty = parseWarpLocalOptions('tasks', {});
    expect(empty.retention).toBeUndefined();

    const fromBare = parseWarpLocalOptions('tasks', bare);
    expect(fromBare.retention).toBeInstanceOf(WriteOutcomeRetention);
    expect(fromBare.retention?.records).toBe(4);
    expect(fromBare.retention?.bytes).toBe(WRITE_OUTCOME_BYTES);

    const logger = new SilentLogger();
    const explicitBudget = ReadBudget.of({ records: 12, bytes: 2048, work: 24 });
    const full = parseWarpLocalOptions('tasks', {
      at: GitStorage.at('.'),
      readBudget: explicitBudget,
      writeBudget: { records: 20, bytes: 4096, work: 40 },
      retention: { maxTransitions: 8, maxBytes: 65_536 },
      logger,
    });
    expect(full.readBudget).toBe(explicitBudget);
    expect(full.writeBudget).toEqual({ records: 20, bytes: 4096, work: 40 });
    expect(full.retention).toEqual(new WriteOutcomeRetention({
      records: 8,
      bytes: 65_536,
      recordBytes: 65_536,
    }));
    expect(full.logger).toBe(logger);
  });

  it('merges partial budget and retention fields with bounded defaults', () => {
    const partial = parseWarpLocalOptions('tasks', {
      readBudget: { records: 16 },
      writeBudget: { bytes: 8192 },
      retention: { maxBytes: 10 * 1024 * 1024 },
    });
    expect(partial.readBudget).toEqual(ReadBudget.of({
      records: 16,
      bytes: DEFAULT_LOCAL_READ_BUDGET.bytes,
      work: DEFAULT_LOCAL_READ_BUDGET.work,
    }));
    expect(partial.writeBudget).toEqual({
      records: DEFAULT_LOCAL_WRITE_BUDGET.records,
      bytes: 8192,
      work: DEFAULT_LOCAL_WRITE_BUDGET.work,
    });
    expect(partial.retention).toEqual(new WriteOutcomeRetention({
      records: WRITE_OUTCOME_RECORDS,
      bytes: 10 * 1024 * 1024,
      recordBytes: MAX_CBOR_DECODE_BYTES,
    }));

    const emptyRetention = parseWarpLocalOptions('tasks', { retention: {} });
    expect(emptyRetention.retention).toBeUndefined();
  });

  it('rejects invalid graph names with a typed WarpError', async () => {
    for (const badGraph of ['', 'bad/../name', 'writers']) {
      await expect(Warp.openLocal(badGraph)).rejects.toBeInstanceOf(WarpError);
    }
  });

  it('rejects non-plain options objects and unknown option keys', async () => {
    const invalid: unknown[] = [
      null,
      42,
      [],
      new Date(0),
      new Map(),
      { unknownOption: true },
      { at: '.', extra: 1 },
    ];
    for (const options of invalid) {
      await expect(
        Reflect.apply(Warp.openLocal, Warp, ['tasks', options]),
      ).rejects.toMatchObject({ code: 'E_WARP_LOCAL_OPTIONS' });
    }
  });

  it('rejects invalid `at` values', async () => {
    const invalid: unknown[] = ['', null, 123, {}];
    for (const at of invalid) {
      await expect(
        Reflect.apply(Warp.openLocal, Warp, ['tasks', { at }]),
      ).rejects.toMatchObject({ code: 'E_WARP_LOCAL_AT' });
    }
  });

  it('rejects invalid `readBudget` values', async () => {
    const invalid: unknown[] = [
      null,
      123,
      [],
      { extra: 1 },
      { records: 0 },
      { records: null },
      { bytes: null },
      { bytes: -1 },
      { work: 1.5 },
      { records: Number.POSITIVE_INFINITY },
    ];
    for (const readBudget of invalid) {
      await expect(
        Reflect.apply(Warp.openLocal, Warp, ['tasks', { readBudget }]),
      ).rejects.toBeInstanceOf(WarpError);
    }
  });

  it('rejects invalid `writeBudget` values', async () => {
    const invalid: unknown[] = [
      null,
      123,
      [],
      { extra: 1 },
      { records: 0 },
      { records: null },
      { work: null },
      { bytes: -5 },
      { work: 2.5 },
      { bytes: Number.NaN },
    ];
    for (const writeBudget of invalid) {
      await expect(
        Reflect.apply(Warp.openLocal, Warp, ['tasks', { writeBudget }]),
      ).rejects.toMatchObject({ code: 'E_WARP_LOCAL_WRITE_BUDGET' });
    }
  });

  it('rejects invalid `retention` values', async () => {
    const invalid: unknown[] = [
      null,
      123,
      [],
      { extra: 1 },
      { maxTransitions: 0 },
      { maxTransitions: null },
      { maxTransitions: -1 },
      { maxTransitions: 1.5 },
      { maxBytes: 0 },
      { maxBytes: null },
      { maxBytes: -10 },
      { maxBytes: 2.5 },
    ];
    for (const retention of invalid) {
      await expect(
        Reflect.apply(Warp.openLocal, Warp, ['tasks', { retention }]),
      ).rejects.toMatchObject({ code: 'E_WARP_LOCAL_RETENTION' });
    }
  });

  it('rejects an invalid logger', async () => {
    await expect(
      Reflect.apply(Warp.openLocal, Warp, ['tasks', { logger: { warn: (): void => {} } }]),
    ).rejects.toMatchObject({ code: 'E_WARP_OPEN_LOGGER' });
  });
});

describe('LocalWarpAccessAdapter (#1454)', () => {
  const observer = ObserverIdentity.of('person', 'local-user');
  const purpose = Purpose.of('tasks', 'display', 1);

  it('issues stable bounded write grants with explicit local-process authority', async () => {
    const access = new LocalWarpAccessAdapter();
    const request = new WarpWriteRequest({
      graph: 'tasks',
      writer: 'alice',
      purpose: 'write',
      intents: [],
    });

    const first = await access.authorizeWrite(request);
    const second = await access.authorizeWrite(request);

    expect(first).toBeInstanceOf(WarpWriteGrant);
    expect(first).toEqual(second);
    expect(first.authority).toBe(LOCAL_PROCESS_AUTHORITY);
    expect(first.budget).toEqual(DEFAULT_LOCAL_WRITE_BUDGET);
  });

  it('grants bounded reads, honors tighter caller budgets, caps larger ones, and grants traversals', async () => {
    const configuredRead = ReadBudget.of({ records: 50, bytes: 4096, work: 100 });
    const access = new LocalWarpAccessAdapter({
      readBudget: configuredRead,
      writeBudget: { records: 10, bytes: 1024, work: 20 },
    });

    const defaultRead = await access.authorizeRead(new WarpReadRequest({
      graph: 'tasks',
      observer,
      purpose,
      question: 'node.property/v1',
      subject: 'n1',
      key: 'title',
      budget: null,
    }));
    expect(defaultRead).toBeInstanceOf(WarpReadGrant);
    expect(defaultRead.authority).toBe(LOCAL_PROCESS_AUTHORITY);
    expect(defaultRead.budget).toEqual(configuredRead);

    const tighter = ReadBudget.of({ records: 5, bytes: 512, work: 10 });
    const tighterGrant = await access.authorizeRead(new WarpReadRequest({
      graph: 'tasks',
      observer,
      purpose,
      question: 'node.property/v1',
      subject: 'n1',
      key: 'title',
      budget: tighter,
    }));
    expect(tighterGrant.budget).toEqual(tighter);

    const oversized = ReadBudget.of({ records: 500, bytes: 100_000, work: 1000 });
    const cappedGrant = await access.authorizeRead(new WarpReadRequest({
      graph: 'tasks',
      observer,
      purpose,
      question: 'node.property/v1',
      subject: 'n1',
      key: 'title',
      budget: oversized,
    }));
    expect(cappedGrant.budget).toEqual(configuredRead);

    const aperture = TraversalAperture.of({
      origin: 'n1',
      maxDepth: 0,
      direction: TraversalDirection.OUT,
    });
    const traversalGrant = await access.authorizeRead(new WarpReadRequest({
      graph: 'tasks',
      observer,
      purpose,
      question: 'node.traverse/v1',
      subject: 'n1',
      key: null,
      aperture,
      budget: null,
    }));
    expect(traversalGrant).toBeInstanceOf(WarpTraversalReadGrant);
    expect(WarpTraversalReadGrant.is(traversalGrant)).toBe(true);
    if (WarpTraversalReadGrant.is(traversalGrant)) {
      expect(traversalGrant.aperture).toBe(aperture);
      expect(traversalGrant.authority).toBe(LOCAL_PROCESS_AUTHORITY);
      expect(traversalGrant.budget).toEqual(configuredRead);
    }
  });

  it('rejects invalid constructor budgets', () => {
    expect(
      () => new LocalWarpAccessAdapter({
        readBudget: { records: 1, bytes: 1, work: 1 },
      }),
    ).toThrow(WarpError);
    expect(
      () => new LocalWarpAccessAdapter({
        writeBudget: { records: 0, bytes: 1, work: 1 },
      }),
    ).toThrow(WarpError);
  });
});

describe('Git identity fallback resolution (#1454)', () => {
  it('injects deterministic fallback identity only when env and git config both lack it', async () => {
    const emptyConfig = async (): Promise<string | null> => null;
    const configured = async (key: string): Promise<string | null> => (
      key === 'user.name' ? 'Configured Name' : 'configured@example.test'
    );

    const injected = await resolveCommitIdentityEnv(emptyConfig, undefined, {});
    expect(injected).toEqual({
      GIT_AUTHOR_NAME: FALLBACK_GIT_NAME,
      GIT_COMMITTER_NAME: FALLBACK_GIT_NAME,
      GIT_AUTHOR_EMAIL: FALLBACK_GIT_EMAIL,
      GIT_COMMITTER_EMAIL: FALLBACK_GIT_EMAIL,
    });

    const preservedConfig = await resolveCommitIdentityEnv(configured, undefined, {});
    expect(preservedConfig).toBeUndefined();

    const preservedCallerEnv = await resolveCommitIdentityEnv(
      emptyConfig,
      {
        GIT_AUTHOR_NAME: 'Caller Author',
        GIT_COMMITTER_NAME: 'Caller Committer',
        GIT_AUTHOR_EMAIL: 'author@example.test',
        GIT_COMMITTER_EMAIL: 'committer@example.test',
      },
      {},
    );
    expect(preservedCallerEnv).toEqual({
      GIT_AUTHOR_NAME: 'Caller Author',
      GIT_COMMITTER_NAME: 'Caller Committer',
      GIT_AUTHOR_EMAIL: 'author@example.test',
      GIT_COMMITTER_EMAIL: 'committer@example.test',
    });

    const partialProcessEnv = await resolveCommitIdentityEnv(
      emptyConfig,
      undefined,
      { GIT_AUTHOR_NAME: 'Env Author', GIT_COMMITTER_EMAIL: 'env@example.test' },
    );
    expect(partialProcessEnv).toEqual({
      GIT_COMMITTER_NAME: FALLBACK_GIT_NAME,
      GIT_AUTHOR_EMAIL: FALLBACK_GIT_EMAIL,
    });
  });
});

describe('Warp close, Symbol.asyncDispose, and non-Git paths (#1454)', () => {
  it('closes idempotently via close() and Symbol.asyncDispose() and rejects subsequent operations', async () => {
    const warp = await open(await repository());
    const observer = ObserverIdentity.of('person', 'reader');
    const purpose = Purpose.of('tasks', 'display', 1);
    const writer = warp.as('alice');
    const view = warp.forObserver(observer);

    const first = warp.close();
    const second = warp[Symbol.asyncDispose]();
    expect(second).toBe(first);
    await first;
    await expect(warp.close()).resolves.toBeUndefined();
    await expect(warp[Symbol.asyncDispose]()).resolves.toBeUndefined();

    expect(() => warp.as('bob')).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
    expect(() => warp.forObserver(observer)).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
    await expect(writer.execute(intent.node.add({ subject: 'n' }))).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
    await expect(writer.attempts()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
    await expect(writer.reconcile('0'.repeat(32))).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
    await expect(writer.stage('hello')).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
    await expect(Optic(view).forPurpose(purpose).node('n').read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  });

  it('rejects `at` pointing outside any Git repository or to a missing directory with a typed WarpError', async () => {
    const nonGit = await tempDirectory('warp-non-git-');
    await expect(Warp.openLocal('tasks', { at: nonGit })).rejects.toBeInstanceOf(WarpError);

    const missing = join(nonGit, 'does-not-exist');
    await expect(Warp.openLocal('tasks', { at: missing })).rejects.toBeInstanceOf(WarpError);
  });
});
