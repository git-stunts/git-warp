import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import CheckpointController from '../../../src/domain/services/controllers/CheckpointController.ts';
import { PatchDiscovery } from '../../../src/domain/services/controllers/PatchDiscovery.ts';
import CheckpointTailBasisLoader from '../../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type OpticAnswer, CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, Coordinate, ObserverIdentity, Optic, PageSize, Purpose, ReadBudget, WarpAccessDenied } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

beforeEach(() => {
  const wholeState = () => { throw new Error('inventory read reached a whole-state path'); };
  vi.spyOn(RuntimeHost.prototype, '_materializeGraph').mockImplementation(wholeState);
  vi.spyOn(RuntimeHost.prototype, 'materialize').mockImplementation(wholeState);
  vi.spyOn(RuntimeHost.prototype, 'materializeCoordinate').mockImplementation(wholeState);
  vi.spyOn(CheckpointController.prototype, 'createCheckpoint').mockImplementation(wholeState);
  vi.spyOn(CheckpointTailBasisLoader.prototype, 'load').mockImplementation(wholeState);
  vi.spyOn(PatchDiscovery.prototype, 'loadPatchChainFromSha').mockImplementation(wholeState);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

it('completes an empty entity inventory without emitting an occurrence or a continuation', async () => {
  const warp = await open(await repository());
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1));
  const observation = await query.entities().page(PageSize.of(1)).read();
  const answers: OpticAnswer[] = [];
  for await (const answer of observation) { answers.push(answer); }
  expect(answers).toEqual([]);
  expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
});

it('resumes across two writers at the original basis after another admission', async () => {
  const warp = await open(await repository());
  const add = (subject: string) => intent.entity.add({ subject, properties: { title: subject } });
  retained(await warp.as('alice').execute(add('first')));
  retained(await warp.as('bob').execute(add('second')));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const first = await query.read();
  const readings: OpticAnswer[] = [];
  for await (const value of first) { readings.push(value); }
  expect(readings).toHaveLength(1);
  const receipt = await first.receipt;
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new Error('expected a second inventory page');
  }
  retained(await warp.as('alice').execute(add('later')));
  const second = await query.resume(receipt.coverage.continuation).read();
  for await (const value of second) { readings.push(value); }
  expect(await second.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(readings).toHaveLength(2);
  for (const subject of ['first', 'second']) {
    expect(readings).toContainEqual(expect.objectContaining({
      representation: { subject }, initialProperties: { title: subject },
    }));
  }
});

it('authorizes a graph-wide inventory before emitting any admissions', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'private', properties: { title: 'private' } })));
  const authorize = vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('private inventory'));
  const observer = ObserverIdentity.of('person', 'reader');
  const purpose = Purpose.of('inventory', 'display', 1);
  const observation = await Optic(warp.forObserver(observer)).forPurpose(purpose).entities().read();
  const answers: OpticAnswer[] = [];
  for await (const answer of observation) { answers.push(answer); }
  expect(answers).toEqual([]);
  expect(authorize).toHaveBeenCalledOnce();
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ observer, purpose, subject: null, edge: null }));
  expect(await observation.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
});


it('keeps the first page byte limit when a resume asks for a larger budget', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(['one', 'two'].map(subject =>
    intent.entity.add({ subject, properties: { title: subject } }))));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const measured = await query.read();
  const firstAnswers: OpticAnswer[] = [];
  for await (const answer of measured) { firstAnswers.push(answer); }
  expect(firstAnswers).toHaveLength(1);
  const bytes = new TextEncoder().encode(JSON.stringify(firstAnswers[0])).length;
  expect((await measured.receipt).bytes).toBe(bytes);
  const limited = query.withBudget(ReadBudget.of({ records: 64, bytes, work: 64 }));
  const first = await limited.read();
  const receipt = await first.receipt;
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new Error('expected a continuation after one inventory admission');
  }
  const second = await limited.resume(receipt.coverage.continuation)
    .withBudget(ReadBudget.of({ records: 64, bytes: bytes * 2, work: 64 })).read();
  const answers: OpticAnswer[] = [];
  for await (const answer of second) { answers.push(answer); }
  expect(answers).toEqual([]);
  expect(await second.receipt).toMatchObject({ status: 'budget-exhausted', bytes: 0, aggregate: { pages: 2, bytes } });
});

it('retains each of three inventory pages and accounts for every record and byte', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(['one', 'two', 'three'].map(subject =>
    intent.entity.add({ subject, properties: { title: subject } }))));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1)).withCoordinate();
  const coordinates = new Set<string>();
  const answers: OpticAnswer[] = [];
  let observation = await query.read();
  let totalRecords = 0;
  let totalBytes = 0;
  for (let page = 1; page <= 3; page++) {
    const values: OpticAnswer[] = [];
    for await (const value of observation) { values.push(value); }
    expect(values).toHaveLength(1);
    answers.push(...values);
    const receipt = await observation.receipt;
    if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coordinate instanceof Coordinate)) {
      throw new Error('Expected a retained inventory page');
    }
    coordinates.add(receipt.coordinate.toString());
    const chargedBytes = new TextEncoder().encode(JSON.stringify(values[0])).length;
    expect(receipt.bytes).toBe(chargedBytes);
    expect(receipt.records).toBeGreaterThan(0);
    totalBytes += chargedBytes;
    totalRecords += receipt.records;
    expect(receipt.aggregate).toMatchObject({ pages: page, records: totalRecords, bytes: totalBytes });
    if (page === 3) {
      expect(receipt.coverage).toBe(CompleteCoverage.INSTANCE);
    } else {
      if (!(receipt.coverage instanceof ContinuedCoverage)) { throw new Error('Expected another inventory page'); }
      observation = await query.resume(receipt.coverage.continuation).read();
    }
  }
  expect(coordinates.size).toBe(3);
  for (const subject of ['one', 'two', 'three']) {
    expect(answers).toContainEqual(expect.objectContaining({ representation: { subject } }));
  }
});
