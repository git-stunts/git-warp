import { afterEach, describe, expect, it } from 'vitest';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import { intent } from '../../../advanced.ts';
import { CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose, RefusedObservationReceipt } from '../../../index.ts';
import type { OpticObservation, OpticQuery, OpticReceipt, PageContinuation } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained, storedStrand } from '../../helpers/WarpWriteFixture.ts';

/** #1052, decision D1: a Warp that closes refuses new reads, and its read executor refuses every resume. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  await disposeWarpFixtures();
});

async function receiptOf(observation: OpticObservation): Promise<OpticReceipt> {
  for await (const reading of observation) {
    expect(reading).toBeDefined();
  }
  return await observation.receipt;
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

describe('Warp reads after close', () => {
  it('refuses a resume after close without reading, and throws on a new read', async () => {
    const warp = await open(await repository());
    retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'project' }),
      intent.node.add({ subject: 'task:a' }),
      intent.node.add({ subject: 'task:b' }),
      intent.edge.add({ from: 'project', to: 'task:a', label: 'has' }),
      intent.edge.add({ from: 'project', to: 'task:b', label: 'has' }),
    ]));
    const query: OpticQuery = Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('project').edgesAround().page(PageSize.of(1));
    const first = await receiptOf(await query.read());

    await warp.close();
    const afterClose = await receiptOf(await query.resume(continuationOf(first)).read());

    expect(afterClose).toBeInstanceOf(RefusedObservationReceipt);
    expect(afterClose).toMatchObject({ cause: 'continuation-session-closed', records: 0 });
    await expect(query.read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  });
});

it('closes both an active strand reader and a strand issued before its first read', async () => {
  const path = await repository();
  const warp = await open(path);
  const activeId = await storedStrand(path, 'active-strand');
  const idleId = await storedStrand(path, 'idle-strand');
  const inventory = (id: string) => Optic(issuedStrand(warp, id).forObserver(READER)).forPurpose(DISPLAY).entities();
  const active = inventory(activeId);
  const idle = inventory(idleId);
  for (let read = 0; read < 2; read++) {
    expect(await receiptOf(await active.read())).toBeInstanceOf(CompletedObservationReceipt);
  }

  await warp.close();

  await expect(active.read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  await expect(idle.read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  expect(() => issuedStrand(warp, activeId)).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
});

it('returns a typed failure when the issued strand descriptor is missing', async () => {
  const warp = await open(await repository());
  const view = issuedStrand(warp, 'b'.repeat(64)).forObserver(READER);
  const query = Optic(view).forPurpose(DISPLAY);
  const receipt = await receiptOf(await query.entities().read());
  expect(receipt).toMatchObject({ status: 'failed', cause: 'E_STRAND_NOT_FOUND', records: 0, bytes: 0 });
  const traversal = await query.node('origin').traverse({ maxDepth: 0 }).read();
  expect(await traversal.receipt).toMatchObject({
    status: 'failed', cause: 'captured-traversal-basis-unavailable', records: 0, bytes: 0,
  });
});

it('rejects a strand producer call without an opened Warp', () => {
  // @ts-expect-error An address alone does not carry the issuing Warp's runtime.
  expect(() => issuedStrand({ graph: 'events' }, 'b'.repeat(64))).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
});
