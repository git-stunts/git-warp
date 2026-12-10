import { afterEach, describe, expect, it, vi } from 'vitest';
import { nodeReadingOf } from '../../helpers/opticAnswers.ts';
import { intent } from '../../../advanced.ts';
import { ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import type { OpticObservation, OpticReading, Warp } from '../../../index.ts';
import ConcurrentValue from '../../../src/domain/api/ConcurrentValue.ts';
import LifecyclePlurality from '../../../src/domain/api/LifecyclePlurality.ts';
import RegisterPlurality from '../../../src/domain/api/RegisterPlurality.ts';
import handleRepair from '../../../bin/cli/commands/repair.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { GRAPH, disposeWarpFixtures, open, repository, retained, unseen } from '../../helpers/WarpWriteFixture.ts';

/**
 * #1052: an Optic reading reports the concurrency behind its answer. The rival writes go
 * through the legacy patch path (see `unseen`), which records no causality, so each
 * plurality is `underdetermined`.
 */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('docs', 'display', 1);

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function readingOf(observation: OpticObservation): Promise<OpticReading | undefined> {
  const readings: OpticReading[] = [];
  for await (const reading of observation) {
    readings.push(nodeReadingOf(reading));
  }
  expect((await observation.receipt).status).toBe('completed');
  return readings[0];
}

async function rebuildImportedCone(path: string): Promise<void> {
  const options = { repo: path, lane: GRAPH, writer: 'maintenance', writerExplicit: true, json: true, jsonl: false, help: false };
  await handleRepair({ options, args: ['--action', 'cone'] });
}

async function titleOf(warp: Warp): Promise<OpticReading | undefined> {
  return await readingOf(await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('doc').prop('title').read());
}

describe('a reading reports concurrent siblings', () => {
  it('reports RegisterPlurality for a register two writers set without seeing each other', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'alices' })]));
    await unseen(path, 'bob', (patch) => { patch.setProperty('doc', 'title', 'bobs'); });
    await rebuildImportedCone(path);
    const materialize = vi.spyOn(RuntimeHost.prototype, 'materialize');

    const reading = await titleOf(warp);

    expect(reading).toMatchObject({ present: true, value: 'bobs' });
    expect(reading?.plurality).toEqual([new RegisterPlurality({
      subject: 'doc', key: 'title', winner: new ConcurrentValue({ writer: 'bob', value: 'bobs' }),
      siblings: [new ConcurrentValue({ writer: 'alice', value: 'alices' })], overflow: 0, causality: 'underdetermined',
    })]);
    expect(materialize).not.toHaveBeenCalled();
  });

  it('reports LifecyclePlurality when a remove raced an edit', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'alices' })]));
    await unseen(path, 'bob', (patch) => { patch.removeNode('doc'); });
    await unseen(path, 'carol', (patch) => { patch.setProperty('doc', 'title', 'carols'); });
    await rebuildImportedCone(path);

    const presence = await readingOf(await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('doc').read());
    // Bob's remove records no causal frontier, so it observed only its own chain: Alice's add races it too.

    expect(presence?.plurality).toEqual([new LifecyclePlurality({
      element: { kind: 'node', subject: 'doc' }, removedBy: ['bob'], editedBy: ['alice', 'carol'], overflow: 0, causality: 'underdetermined',
    })]);
    expect((await titleOf(warp))?.plurality).toContainEqual(presence?.plurality[0]);
  });

  it('reports no plurality for one writer\'s sequential writes', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
    retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));

    expect(await titleOf(warp)).toMatchObject({ value: 'two', plurality: [] });
  });
});
