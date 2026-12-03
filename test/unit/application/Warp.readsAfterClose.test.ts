import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose, RefusedObservationReceipt } from '../../../index.ts';
import type { OpticObservation, OpticQuery, OpticReceipt, PageContinuation } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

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
