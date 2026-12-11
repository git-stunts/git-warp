import { expect, it, vi } from 'vitest';
import { CompletedObservationReceipt, ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import Strand from '../../../src/application/Strand.ts';

it('binds each inventory read to the issued strand and the observer selected on that strand', async () => {
  const strandId = 'b'.repeat(64);
  const observer = ObserverIdentity.of('person', 'reader');
  const purpose = Purpose.of('inventory', 'display', 1);
  const receipt = new CompletedObservationReceipt({
    graph: 'events', observer: observer.toString(), purpose: purpose.toString(), question: 'entity.inventory/v1', records: 0,
  });
  const read = vi.fn(async () => new OpticObservation(receipt));
  const strand = new Strand(strandId, read);
  const view = strand.forObserver(observer);
  const query = Optic(view).forPurpose(purpose).entities();
  expect(read).not.toHaveBeenCalled();
  expect(await (await query.read()).receipt).toBe(receipt);
  expect(read).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ strandId, observer, purpose }));
});

it('rejects a strand view without an observer identity', () => {
  const strand = new Strand('b'.repeat(64), vi.fn());
  // @ts-expect-error A JavaScript caller can omit the required identity.
  expect(() => strand.forObserver()).toThrow('ObservedStrand requires an ObserverIdentity');
});
