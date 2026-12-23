import GitCasStrandStoreAdapter from '../../../src/infrastructure/adapters/GitCasStrandStoreAdapter.ts';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, ContinuedCoverage, PageSize, ObserverIdentity, Optic, Purpose, ReadBudget, TraversalAperture, TraversalDirection, WarpAccessDenied, WarpReadGrant, WarpTraversalReadGrant, type OpticAnswer } from '../../../index.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import { disposeWarpFixtures, git, open, repository, retained, storedStrand, TestAccess, withStrandHost } from '../../helpers/WarpWriteFixture.ts';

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
  const strand = issuedStrand(warp, strandId);
  const observer = ObserverIdentity.of('person', 'reader');
  const view = strand.forObserver(observer);
  const traps = WholeStateTraps.arm();
  try {
    const observation = await Optic(view).forPurpose(Purpose.of('inventory', 'display', 1)).entities().read();
    const answers: OpticAnswer[] = [];
    for await (const answer of observation) { answers.push(answer); }
    expect(answers).toEqual([expect.objectContaining({ representation: { subject: 'inherited' } })]);
    expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
    expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strandId, observer }));
    expect(traps.hits).toEqual([]);
  } finally {
    traps.disarm();
  }
});

it('drops the pending strand inventory pin when its Warp closes', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(['one', 'two'].map(subject => intent.entity.add({ subject, properties: { title: subject } }))));
  const strand = issuedStrand(warp, await storedStrand(path, 'inventory'));
  const query = Optic(strand.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  expect(await (await query.read()).receipt).toMatchObject({ coverage: expect.any(ContinuedCoverage) });
  const pins = () => git(path, ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions']);
  expect(pins()).toMatch(/^refs\/warp-local\/read-sessions\//u);
  await warp.close();
  expect(pins()).toBe('');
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


it('reads pinned edges and attachment metadata and enforces the shipped traversal policy', async () => {
  const path = await repository();
  const access = new TestAccess();
  const warp = await open(path, {}, access);
  const writer = warp.as('alice');
  const edge = { from: 'parent', to: 'child', label: 'owns' };
  const asset = await writer.stage('pinned');
  assert(!(asset instanceof WarpAccessDenied), 'The fixture writer must be authorized to stage the pinned attachment');
  retained(await writer.execute([
    intent.node.add({ subject: edge.from }), intent.node.add({ subject: edge.to }),
    intent.edge.add(edge), intent.edge.attachContent({ ...edge, content: asset }),
  ]));
  const strandId = await storedStrand(path, 'pinned');
  retained(await writer.execute(intent.node.remove({ subject: edge.to })));
  const authorize = vi.spyOn(access, 'authorizeRead').mockImplementation(async request => {
    const grant = { authority: 'reader', budget: ReadBudget.of({ records: 128, bytes: 4096, work: 128 }) };
    return request.aperture === null ? new WarpReadGrant(grant) : new WarpTraversalReadGrant({ ...grant, aperture: request.aperture });
  });
  const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const query = Optic(view).forPurpose(Purpose.of('strand', 'display', 1));
  const traps = WholeStateTraps.arm();
  try {
    const exact = query.edge(edge.from, edge.to, edge.label);
    expect(await Array.fromAsync(await exact.read())).toMatchObject([{ ...edge, present: true }]);
    expect(await Array.fromAsync(await query.node(edge.from).edgesAround().read())).toMatchObject([{ ...edge, present: true }]);
    expect(await Array.fromAsync(await exact.content().read())).toMatchObject([{ attachment: { size: 6 } }]);
    const traversal = await query.node(edge.from).traverse({ maxDepth: 1 }).read();
    expect(await Array.fromAsync(traversal)).toMatchObject([{ ...edge, depth: 1, present: true }]);
    // The strand still holds the child that the lane removed. The origin and one reading: two records.
    expect(await traversal.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage), records: 2 });
    expect(authorize.mock.calls.map(([request]) => request.strandId)).toEqual([strandId, strandId, strandId, strandId]);
    expect(traps.hits).toEqual([]);
  } finally {
    traps.disarm();
  }
});

it('uses one descriptor revision for seed and tips and resolves it again on the next read', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'seed', properties: { title: 'seed' } })));
  const strandId = await storedStrand(path, 'single-revision');
  const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const inventory = Optic(view).forPurpose(Purpose.of('inventory', 'display', 1)).entities();
  const descriptor = GitCasStrandStoreAdapter.prototype.readDescriptor;
  using reads = vi.spyOn(GitCasStrandStoreAdapter.prototype, 'readDescriptor')
    .mockImplementationOnce(descriptor).mockResolvedValue(null);
  const first = await inventory.read();
  expect(await Array.fromAsync(first)).toMatchObject([{ representation: { subject: 'seed' } }]);
  expect(await first.receipt).toMatchObject({ status: 'completed' });
  expect(reads).toHaveBeenCalledTimes(1);
  const next = await inventory.read();
  expect(await next.receipt).toMatchObject({ status: 'failed', cause: 'E_STRAND_NOT_FOUND' });
  expect(reads).toHaveBeenCalledTimes(2);
});

it('drops removed braid data after unbraiding or re-braiding a strand with or without own overlay writes', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'base' })));
  const braidA = await storedStrand(path, 'braid-a');
  const braidB = await storedStrand(path, 'braid-b');
  const cleanTarget = await storedStrand(path, 'clean-target');
  const ownedTarget = await storedStrand(path, 'owned-target');
  await withStrandHost(path, async host => {
    await host.patchStrand(braidA, patch => { patch.addNode('from-braid-a'); });
    await host.patchStrand(braidB, patch => { patch.addNode('from-braid-b'); });
    await host.patchStrand(ownedTarget, patch => { patch.addNode('own-node'); });
    await host.braidStrand(cleanTarget, { braidedStrandIds: [braidA], writable: false });
    await host.braidStrand(ownedTarget, { braidedStrandIds: [braidA], writable: false });
  });
  const readNode = async (strandId: string, subject: string) => {
    const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
    const observation = await Optic(view).forPurpose(Purpose.of('strand', 'display', 1)).node(subject).read();
    const answers = await Array.fromAsync(observation);
    expect(await observation.receipt).toMatchObject({ status: 'completed' });
    return answers;
  };
  expect(await readNode(cleanTarget, 'from-braid-a')).toMatchObject([{ subject: 'from-braid-a', present: true }]);
  expect(await readNode(ownedTarget, 'from-braid-a')).toMatchObject([{ subject: 'from-braid-a', present: true }]);
  expect(await readNode(ownedTarget, 'own-node')).toMatchObject([{ subject: 'own-node', present: true }]);
  const beforeUnbraid = git(path, ['rev-parse', `refs/warp/todos/cone/strands/${cleanTarget}/head`]);
  await withStrandHost(path, async host => {
    await host.braidStrand(cleanTarget, { braidedStrandIds: [], writable: false });
    await host.braidStrand(ownedTarget, { braidedStrandIds: [], writable: false });
  });
  expect(await readNode(cleanTarget, 'from-braid-a')).toMatchObject([{ subject: 'from-braid-a', present: false }]);
  expect(await readNode(cleanTarget, 'base')).toMatchObject([{ subject: 'base', present: true }]);
  expect(git(path, ['rev-parse', `refs/warp/todos/cone/strands/${cleanTarget}/head`])).not.toBe(beforeUnbraid);
  expect(await readNode(ownedTarget, 'from-braid-a')).toMatchObject([{ subject: 'from-braid-a', present: false }]);
  expect(await readNode(ownedTarget, 'own-node')).toMatchObject([{ subject: 'own-node', present: true }]);
  await withStrandHost(path, async host => {
    await host.braidStrand(cleanTarget, { braidedStrandIds: [braidB], writable: false });
  });
  expect(await readNode(cleanTarget, 'from-braid-a')).toMatchObject([{ subject: 'from-braid-a', present: false }]);
  expect(await readNode(cleanTarget, 'from-braid-b')).toMatchObject([{ subject: 'from-braid-b', present: true }]);
});
