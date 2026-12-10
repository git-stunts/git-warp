import GitCasStrandStoreAdapter from '../../../src/infrastructure/adapters/GitCasStrandStoreAdapter.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, ObserverIdentity, Optic, Purpose, ReadBudget, TraversalAperture, TraversalDirection, WarpTraversalReadGrant, type OpticAnswer } from '../../../index.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { PatchDiscovery } from '../../../src/domain/services/controllers/PatchDiscovery.ts';
import { disposeWarpFixtures, open, repository, retained, storedStrand, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

it('reads the issued strand inventory at its pinned parent frontier after the parent advances', async () => {
  const path = await repository();
  const access = new TestAccess();
  const warp = await open(path, {}, access);
  const writer = warp.as('alice');
  retained(await writer.execute(intent.entity.add({ subject: 'inherited', properties: { title: 'inherited' } })));
  const strandId = await storedStrand(path, 'review');
  retained(await writer.execute(intent.entity.add({ subject: 'later', properties: { title: 'later' } })));
  const authorize = vi.spyOn(access, 'authorizeRead');
  const trap = () => { throw new Error('strand inventory reached whole-state history'); };
  vi.spyOn(RuntimeHost.prototype, '_materializeGraph').mockImplementation(trap);
  vi.spyOn(RuntimeHost.prototype, 'materialize').mockImplementation(trap);
  vi.spyOn(PatchDiscovery.prototype, 'loadPatchChainFromSha').mockImplementation(trap);
  const strand = issuedStrand(warp, strandId);
  const observer = ObserverIdentity.of('person', 'reader');
  const view = strand.forObserver(observer);
  const observation = await Optic(view).forPurpose(Purpose.of('inventory', 'display', 1)).entities().read();
  const answers: OpticAnswer[] = [];
  for await (const answer of observation) { answers.push(answer); }
  expect(answers).toEqual([expect.objectContaining({ representation: { subject: 'inherited' } })]);
  expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strandId, observer }));
});

it('binds a denied traversal to strand ref metadata without opening a descriptor', async () => {
  const path = await repository();
  const access = new TestAccess(['reader']);
  const warp = await open(path, {}, access);
  const strandId = await storedStrand(path, 'private-review');
  const payload = vi.spyOn(GitCasStrandStoreAdapter.prototype, 'readDescriptorRevision');
  const authorize = vi.spyOn(access, 'authorizeRead');
  const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const observation = await Optic(view).forPurpose(Purpose.of('tasks', 'display', 1))
    .node('epic').traverse({ maxDepth: 0 }).read();
  expect(await observation.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
  expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strandId, revision: expect.stringMatching(/^[0-9a-f]{64}$/u) }));
  expect(payload).not.toHaveBeenCalled();
});

it('completes a granted depth-zero strand traversal from ref metadata alone', async () => {
  const path = await repository();
  const access = new TestAccess();
  const warp = await open(path, {}, access);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'epic' })));
  const strandId = await storedStrand(path, 'epic-review');
  const payload = vi.spyOn(GitCasStrandStoreAdapter.prototype, 'readDescriptorRevision');
  const currentDescriptor = vi.spyOn(GitCasStrandStoreAdapter.prototype, 'readDescriptor').mockRejectedValue(new Error('traversal re-read a moving descriptor'));
  const aperture = TraversalAperture.of({ origin: 'epic', direction: TraversalDirection.BOTH, maxDepth: 0 });
  const authorize = vi.spyOn(access, 'authorizeRead').mockImplementation(async request => {
    expect(payload).not.toHaveBeenCalled();
    return new WarpTraversalReadGrant({ authority: 'reader', budget: request.budget ?? ReadBudget.of({ records: 32, bytes: 4096, work: 32 }), aperture });
  });
  const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const observation = await Optic(view).forPurpose(Purpose.of('tasks', 'display', 1))
    .node('epic').traverse({ maxDepth: 0, direction: TraversalDirection.BOTH }).read();
  expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strandId }));
  expect(currentDescriptor).not.toHaveBeenCalled();
  expect(payload).not.toHaveBeenCalled();
});
