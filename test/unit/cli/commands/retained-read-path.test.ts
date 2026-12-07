import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { intent } from '../../../../advanced.ts';
import handleObserve from '../../../../bin/cli/commands/observe.ts';
import handleRepair from '../../../../bin/cli/commands/repair.ts';
import type { McpJsonValue } from '../../../../bin/cli/commands/mcp/McpJsonValue.ts';
import { closeCliStorages, createPersistence } from '../../../../bin/cli/shared.ts';
import type { CliOptions } from '../../../../bin/cli/types.ts';
import { writeThroughWarp } from '../../../helpers/WarpSeed.ts';

import { serializeFrontier } from '../../../../src/domain/services/Frontier.ts';
import { createEmptyState } from '../../../../src/domain/services/JoinReducer.ts';
import { serializeFullState } from '../../../../src/domain/services/state/CheckpointSerializer.ts';
import { computeStateHash } from '../../../../src/domain/services/state/StateSerializer.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import defaultCrypto from '../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { encodeLegacyCheckpointMessage } from '../../../../scripts/migrations/v17.0.0/LegacyCheckpointCommitMessageCodec.ts';
import { upgradeV16ToV17 } from '../../../../scripts/upgrade-v16-to-v17.ts';

const READING_ARGS = ['--observer', 'role-reader', '--reading',
  '{"kind":"property.get","subject":"user:alice","key":"role"}'];

describe('retained CLI read path with real Git storage', () => {
  let repository: string;
  let options: CliOptions;

  beforeEach(async () => {
    repository = await mkdtemp(join(tmpdir(), 'warp-cli-retained-'));
    execFileSync('git', ['init', '-q', repository], { timeout: 10_000 });
    options = { repo: repository, lane: 'events', writer: 'cli-reader',
      writerExplicit: true, json: true, jsonl: false, help: false };
    await writeThroughWarp(repository, 'events', 'alice', [
      intent.node.add({ subject: 'user:alice' }),
      intent.property.set({ subject: 'user:alice', key: 'role', value: 'admin' }),
    ]);
    await writeThroughWarp(repository, 'other', 'alice', [
      intent.node.add({ subject: 'user:alice' }),
      intent.property.set({ subject: 'user:alice', key: 'role', value: 'guest' }),
    ]);
  });

  afterEach(async () => {
    await closeCliStorages();
    await rm(repository, { recursive: true, force: true });
  });

  it('observes the selected Lane through the retained Runtime read path', async () => {
    await handleRepair({ options, args: ['--action', 'materialization'] });
    await handleRepair({ options: { ...options, lane: 'other' }, args: ['--action', 'materialization'] });
    const result = await handleObserve({ options, args: READING_ARGS });

    expect(result.payload).toMatchObject({
      type: 'Observation', lane: 'events', observer: { id: 'role-reader' },
      readings: [{ type: 'Reading', value: 'admin' }],
      receipt: { type: 'Receipt', operation: 'observe', lane: 'events',
        writer: 'cli-reader', status: 'completed', observer: { id: 'role-reader' } },
    });
    expect(result.human).toContain('admin');
    const lines: McpJsonValue[] = [];
    for await (const line of result.lines) lines.push(line);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ type: 'Reading', value: 'admin' });
    expect(lines[1]).toMatchObject({ type: 'Receipt', status: 'completed', lane: 'events' });
  });

  it('streams the selected Lane followed by its observation receipt', async () => {
    await handleRepair({ options, args: ['--action', 'materialization'] });
    await handleRepair({ options: { ...options, lane: 'other' }, args: ['--action', 'materialization'] });
    const result = await handleObserve({ options: { ...options, jsonl: true }, args: READING_ARGS });
    expect(result.payload).toBeUndefined();
    expect(result.human).toBeUndefined();
    const lines: McpJsonValue[] = [];
    for await (const line of result.lines) lines.push(line);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ type: 'Reading', value: 'admin' });
    expect(lines[1]).toMatchObject({ type: 'Receipt', operation: 'observe', lane: 'events',
      writer: 'cli-reader', status: 'completed', observer: { id: 'role-reader' } });
  });

  it.each([null, ''])('rejects an absent Lane (%s) before observing', async (lane) => {
    for (const jsonl of [false, true]) {
      await expect(handleObserve({ options: { ...options, lane, jsonl }, args: READING_ARGS }))
        .rejects.toMatchObject({ message: '--lane <name> is required', code: 'E_USAGE', exitCode: 1 });
    }
  });

  it('repairs materialization and publishes a checkpoint for the selected Lane', async () => {
    const checkpoints = () => execFileSync('git', ['for-each-ref', '--format=%(refname)',
      'refs/warp/events/checkpoints'], { cwd: repository, encoding: 'utf8', timeout: 10_000 }).trim();
    expect(checkpoints()).toBe('');

    const result = await handleRepair({ options, args: ['--action', 'materialization'] });

    expect(result).toMatchObject({
      payload: { type: 'Repair', action: 'materialization', lane: 'events', status: 'completed' },
      exitCode: 0,
    });
    expect(result.human).toContain('"status": "completed"');
    expect(checkpoints()).toBe('refs/warp/events/checkpoints/head');
    const observed = await handleObserve({ options, args: READING_ARGS });
    expect(observed.payload).toMatchObject({ readings: [{ value: 'admin' }] });
  });

  it('rebuilds an obsolete checkpoint explicitly and archives the original ref target', async () => {
    const git = (...args: string[]): string => execFileSync('git', args, {
      cwd: repository, encoding: 'utf8', timeout: 10_000,
    }).trim();
    const repair = { options, args: ['--action', 'materialization'] };
    await handleRepair(repair);
    const head = 'refs/warp/events/checkpoints/head';
    const writer = 'refs/warp/events/writers/alice';
    const originalWriter = git('rev-parse', writer);
    const current = git('rev-parse', head);
    const oldMessage = git('show', '-s', '--format=%B', current)
      .split('\n').filter((line) => !line.startsWith('eg-basis-admission:')).join('\n');
    const oldCheckpoint = git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit-tree', git('rev-parse', `${current}^{tree}`), '-p', originalWriter, '-m', oldMessage);
    git('update-ref', head, oldCheckpoint, current);

    await expect(handleObserve({ options, args: READING_ARGS })).rejects
      .toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    expect(git('rev-parse', head)).toBe(oldCheckpoint);

    await expect(handleRepair(repair)).resolves.toMatchObject({ exitCode: 0 });
    expect(git('rev-parse', head)).not.toBe(oldCheckpoint);
    expect(git('rev-parse', writer)).toBe(originalWriter);
    expect(git('rev-parse', `refs/warp-local/events/basis-archive/checkpoint/${oldCheckpoint}`)).toBe(oldCheckpoint);
    const observed = await handleObserve({ options, args: READING_ARGS });
    expect(observed.payload).toMatchObject({ readings: [{ value: 'admin' }] });
  });

  it('rebuilds the packaged legacy upgrade from writer history instead of restamping saved state', async () => {
    const { persistence, runtimeStorage } = await createPersistence(repository);
    const head = 'refs/warp/events/checkpoints/head';
    const writerRef = 'refs/warp/events/writers/alice';
    const writerTip = await persistence.readRef(writerRef);
    if (writerTip === null) { throw new Error('Expected the fixture writer tip'); }
    const frontier = new Map([['alice', writerTip]]);
    const state = createEmptyState();
    const [frontierOid, stateOid, stateHash] = await Promise.all([
      persistence.writeBlob(serializeFrontier(frontier, { codec: defaultCodec })),
      persistence.writeBlob(serializeFullState(state, { codec: defaultCodec })),
      computeStateHash(state, { codec: defaultCodec, crypto: defaultCrypto }),
    ]);
    const treeOid = await persistence.writeTree([`100644 blob ${frontierOid}\tfrontier.cbor`, `100644 blob ${stateOid}\tstate.cbor`]);
    const previous = execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit-tree', treeOid, '-p', writerTip, '-m', encodeLegacyCheckpointMessage({ graph: 'events', stateHash, schema: 4 })],
    { cwd: repository, encoding: 'utf8', timeout: 10_000 }).trim();
    await persistence.updateRef(head, previous);

    const result = await upgradeV16ToV17({ persistence, runtimeStorage, graphNames: ['events'] });

    const checkpoint = result.graphs[0]?.checkpoint;
    expect(checkpoint).toMatchObject({ status: 'upgraded', previousCheckpointSha: previous });
    expect(await persistence.readRef(head)).toBe(checkpoint?.upgradedCheckpointSha);
    expect(await persistence.readRef(`refs/warp-local/events/basis-archive/checkpoint/${previous}`)).toBe(previous);
    expect(await persistence.readRef(writerRef)).toBe(writerTip);
    expect((await handleObserve({ options, args: READING_ARGS })).payload).toMatchObject({ readings: [{ value: 'admin' }] });
  });

  it('explicitly rebuilds the lane cone without changing its writer ref', async () => {
    const git = (...args: string[]): string => execFileSync('git', args, {
      cwd: repository, encoding: 'utf8', timeout: 10_000,
    }).trim();
    const writer = 'refs/warp/events/writers/alice';
    const writerTip = git('rev-parse', writer);

    await expect(handleRepair({ options, args: ['--action', 'cone'] })).resolves.toMatchObject({
      payload: { type: 'Repair', action: 'cone', lane: 'events', status: 'completed' },
      exitCode: 0,
    });
    expect(git('rev-parse', writer)).toBe(writerTip);
    expect(git('cat-file', '-t', 'refs/warp/events/cone/head')).toBe('tree');
  });

  it.each([null, ''])('rejects an absent Lane (%s) before repair', async (lane) => {
    await expect(handleRepair({ options: { ...options, lane }, args: ['--action', 'materialization'] }))
      .rejects.toMatchObject({ message: '--lane <name> is required', code: 'E_USAGE', exitCode: 1 });
  });
});
