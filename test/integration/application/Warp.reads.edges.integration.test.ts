import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompletedObservationReceipt, ObserverIdentity, Optic, Purpose, RefusedObservationReceipt, WarpAccessDenied } from '../../../index.ts';
import type { OpticEdgeReading, OpticObservation, OpticReceipt, Warp, WarpReadGrant, WarpReadRequest } from '../../../index.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { edgeReadingOf } from '../../helpers/opticAnswers.ts';
import { TestAccess, disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/** #1052, decision D1: an edge question names `edge(from, to, label)`, as a write does, through `Warp`. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function drained(observation: OpticObservation): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

async function assigned(warp: Warp): Promise<void> {
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'task' }),
    intent.node.add({ subject: 'ada' }),
    intent.edge.add({ from: 'task', to: 'ada', label: 'assignedTo' }),
  ]));
}

async function edgeOf(warp: Warp, from: string, to: string, label: string): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  return await drained(await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).edge(from, to, label).read());
}

describe('Optic edge questions through Warp', () => {
  it('reads an edge written through Warp, with no whole-state materialization', async () => {
    const warp = await open(await repository());
    await assigned(warp);
    const materialize = vi.spyOn(RuntimeHost.prototype, 'materialize');

    const { readings, receipt } = await edgeOf(warp, 'task', 'ada', 'assignedTo');

    expect(readings).toMatchObject([{ from: 'task', to: 'ada', label: 'assignedTo', present: true, plurality: [] }]);
    expect(receipt).toBeInstanceOf(CompletedObservationReceipt);
    expect(receipt).toMatchObject({ question: 'edge.presence/v1', records: 3 });
    expect(materialize).not.toHaveBeenCalled();
  });

  it('answers absence for an edge never written and for a removed edge', async () => {
    const warp = await open(await repository());
    await assigned(warp);

    expect((await edgeOf(warp, 'task', 'ada', 'reviewedBy')).readings).toMatchObject([{ present: false }]);
    retained(await warp.as('alice').execute(intent.edge.remove({ from: 'task', to: 'ada', label: 'assignedTo' })));
    expect((await edgeOf(warp, 'task', 'ada', 'assignedTo')).readings).toMatchObject([{ present: false }]);
  });

  it('lets the access port decide on the edge triple before anything is read', async () => {
    const path = await repository();
    await assigned(await open(path));
    const asked: Array<WarpReadRequest['edge']> = [];
    const narrowed = new (class extends TestAccess {
      override async authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
        asked.push(request.edge);
        return request.edge?.label === 'salaryOf' ? new WarpAccessDenied('not this edge') : await super.authorizeRead(request);
      }
    })();
    const warp = await open(path, {}, narrowed);

    const denied = await edgeOf(warp, 'task', 'ada', 'salaryOf');
    const allowed = await edgeOf(warp, 'task', 'ada', 'assignedTo');

    expect(denied.readings).toEqual([]);
    expect(denied.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(denied.receipt.records).toBe(0);
    expect(allowed.readings).toMatchObject([{ present: true }]);
    expect(asked).toEqual([{ from: 'task', to: 'ada', label: 'salaryOf' }, { from: 'task', to: 'ada', label: 'assignedTo' }]);
  });
});
