import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, ObserverIdentity, Optic, Purpose, type OpticAnswer } from '../../../index.ts';
import Strand from '../../../src/application/Strand.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { PatchDiscovery } from '../../../src/domain/services/controllers/PatchDiscovery.ts';
import { composed, disposeWarpFixtures, open, repository, retained, storedStrand, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

it('reads the issued strand inventory at its pinned parent frontier after the parent advances', async () => {
  const path = await repository();
  const warp = await open(path);
  const writer = warp.as('alice');
  retained(await writer.execute(intent.entity.add({ subject: 'inherited', properties: {} })));
  const strandId = await storedStrand(path, 'review');
  retained(await writer.execute(intent.entity.add({ subject: 'later', properties: {} })));
  const access = new TestAccess();
  const authorize = vi.spyOn(access, 'authorizeRead');
  const composition = await composed(path, access);
  const reader = composition.strandReads(strandId);
  try {
    const trap = () => { throw new Error('strand inventory reached whole-state history'); };
    vi.spyOn(RuntimeHost.prototype, '_materializeGraph').mockImplementation(trap);
    vi.spyOn(RuntimeHost.prototype, 'materialize').mockImplementation(trap);
    vi.spyOn(PatchDiscovery.prototype, 'loadPatchChainFromSha').mockImplementation(trap);
    const strand = new Strand(strandId, request => reader.read(request));
    const observer = ObserverIdentity.of('person', 'reader');
    const view = strand.forObserver(observer);
    const observation = await Optic(view).forPurpose(Purpose.of('inventory', 'display', 1)).entities().read();
    const answers: OpticAnswer[] = [];
    for await (const answer of observation) { answers.push(answer); }
    expect(answers).toEqual([expect.objectContaining({ representation: { subject: 'inherited' } })]);
    expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
    expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strandId, observer }));
  } finally {
    reader.close();
    await composition.closeStreams();
    await composition.close();
  }
});
