import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import continuedInventoryPage from '../../helpers/continuedInventoryPage.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import CheckpointController from '../../../src/domain/services/controllers/CheckpointController.ts';
import { PatchDiscovery } from '../../../src/domain/services/controllers/PatchDiscovery.ts';
import CheckpointTailBasisLoader from '../../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';
import { type OpticAnswer, CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, Coordinate, ObserverIdentity, Optic, PageSize, Purpose, ReadBudget, WarpAccessDenied } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, git, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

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
  retained(await warp.as('alice').execute(add('later')));
  const second = await query.resume(continuedInventoryPage(receipt)).read();
  for await (const value of second) { readings.push(value); }
  expect(await second.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(readings).toHaveLength(2);
  for (const subject of ['first', 'second']) {
    expect(readings).toContainEqual(expect.objectContaining({
      representation: { subject }, initialProperties: { title: subject },
    }));
  }
});

it.each(['before first pull', 'between pages'])('preserves the captured inventory when Git prunes %s', async pause => {
  const path = await repository();
  const warp = await open(path);
  const add = (subject: string) => intent.entity.add({ subject, properties: { title: subject } });
  const subjects = ['first', 'second', 'third', 'fourth'];
  retained(await warp.as('alice').execute(subjects.map(add)));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const firstPage = await query.read();
  const answers: OpticAnswer[] = [];
  if (pause === 'between pages') {
    for await (const answer of firstPage) { answers.push(answer); }
  }
  const records = git(path, ['rev-parse', 'refs/warp/todos/cone/head:records']);
  // Import only the remote writer chain. A local retained write can pin the previous
  // basis through its own custody receipt, masking a missing pagination reference.
  const remote = await repository();
  retained(await (await open(remote)).as('bob').execute(add('later')));
  const writer = 'refs/warp/todos/writers/bob';
  git(path, ['fetch', '--no-tags', remote, writer + ':' + writer]);
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed' });
  git(path, ['reflog', 'expire', '--expire=now', '--all']);
  git(path, ['gc', '--prune=now']);
  expect(git(path, ['cat-file', '-t', records])).toBe('tree');
  if (pause === 'before first pull') {
    for await (const answer of firstPage) { answers.push(answer); }
  }
  let receipt = await firstPage.receipt;
  for (let page = 1; page < subjects.length; page++) {
    const next = await query.resume(continuedInventoryPage(receipt)).read();
    for await (const answer of next) { answers.push(answer); }
    receipt = await next.receipt;
    expect(receipt).toMatchObject({ status: 'completed' });
  }
  expect(answers).toHaveLength(subjects.length);
  for (const subject of subjects) {
    expect(answers).toContainEqual(expect.objectContaining({ representation: { subject } }));
  }
  expect(receipt).toMatchObject({ coverage: expect.any(CompleteCoverage) });
});

it('returns an unavailable-store receipt when pruning wins the race to pin a captured inventory', async () => {
  const path = await repository();
  const warp = await open(path);
  const add = (subject: string) => intent.entity.add({ subject, properties: { title: subject } });
  retained(await warp.as('alice').execute(add('first')));
  const remote = await repository();
  retained(await (await open(remote)).as('bob').execute(add('later')));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pin = GitConeRecordStoreAdapter.prototype.pinReadRoot;
  vi.spyOn(GitConeRecordStoreAdapter.prototype, 'pinReadRoot').mockImplementationOnce(async function(this: GitConeRecordStoreAdapter, root) {
    entered.resolve();
    await resume.promise;
    return await pin.call(this, root);
  });
  const reading = query.read();
  await entered.promise;
  const writer = 'refs/warp/todos/writers/bob';
  git(path, ['fetch', '--no-tags', remote, writer + ':' + writer]);
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed' });
  git(path, ['reflog', 'expire', '--expire=now', '--all']);
  git(path, ['gc', '--prune=now']);
  resume.resolve();
  const observation = await reading;
  expect(await Array.fromAsync(observation)).toEqual([]);
  expect(await observation.receipt).toMatchObject({ status: 'failed', cause: 'E_CONE_STORE_UNAVAILABLE', records: 0, bytes: 0 });
});

it('releases just the completed inventory pin and releases the remaining pin on close', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(['first', 'second'].map(subject => intent.entity.add({ subject, properties: { title: subject } }))));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const pins = () => git(path, ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions']);
  const first = await (await query.read()).receipt;
  const firstRef = pins();
  expect(firstRef).toMatch(/^refs\/warp-local\/read-sessions\/[0-9a-f]+$/u);
  const other = await (await query.read()).receipt;
  const both = pins().split('\n');
  expect(both).toHaveLength(2);
  expect(both).toContain(firstRef);
  expect(await (await query.resume(continuedInventoryPage(first)).read()).receipt)
    .toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(pins().split('\n')).toEqual(both.filter(ref => ref !== firstRef));
  await warp.close();
  expect(pins()).toBe('');
  expect(await (await query.resume(continuedInventoryPage(other)).read()).receipt).toMatchObject({ status: 'refused' });
});

it.each(['cancel', 'deny'])('releases a consumed inventory pin on %s', async outcome => {
  const path = await repository();
  const access = new TestAccess();
  const warp = await open(path, {}, access);
  retained(await warp.as('alice').execute(['one', 'two'].map(subject => intent.entity.add({ subject, properties: { title: subject } }))));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const first = await (await query.read()).receipt;
  const pins = () => git(path, ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions']);
  expect(pins()).toMatch(/^refs\/warp-local\/read-sessions\//u);
  if (outcome === 'deny') {
    vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('permission withdrawn'));
  }
  const resumed = await query.resume(continuedInventoryPage(first)).read();
  if (outcome === 'cancel') {
    expect(await resumed.cancel()).toMatchObject({ status: 'cancelled' });
  } else {
    expect(await resumed.receipt).toMatchObject({ status: 'refused' });
  }
  expect(pins()).toBe('');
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
  const second = await limited.resume(continuedInventoryPage(receipt))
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
    assert(receipt instanceof CompletedObservationReceipt, 'Expected a retained inventory page');
    assert(receipt.coordinate instanceof Coordinate, 'Expected a retained inventory page');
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
      assert(receipt.coverage instanceof ContinuedCoverage, 'Expected another inventory page');
      observation = await query.resume(receipt.coverage.continuation).read();
    }
  }
  expect(coordinates.size).toBe(3);
  for (const subject of ['one', 'two', 'three']) {
    expect(answers).toContainEqual(expect.objectContaining({ representation: { subject } }));
  }
});

async function inventory() {
  const warp = await open(await repository());
  for (const writer of ['a', 'b']) {
    retained(await warp.as(writer).execute(intent.entity.add({ subject: writer, properties: { title: writer } })));
  }
  return Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'demo', 1)).entities();
}

it('limits work independently of records', async () => {
  const query = await inventory();
  const run = await query.withBudget(ReadBudget.of({ records: 64, bytes: 4096, work: 1 })).read();
  expect(await run.receipt).toMatchObject({ status: 'budget-exhausted', records: 0 });
});

it('begins no further record reads after cancellation', async () => {
  const query = await inventory();
  const run = await query.read();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = ConeReader.prototype.records;
  using read = vi.spyOn(ConeReader.prototype, 'records').mockImplementation(async function(this: ConeReader, root, keys) {
    entered.resolve();
    await release.promise;
    return original.call(this, root, keys);
  });
  const next = run[Symbol.asyncIterator]().next();
  await entered.promise;
  const stopped = run.cancel();
  release.resolve();
  await next;
  expect((await stopped).status).toBe('cancelled');
  expect(read).toHaveBeenCalledTimes(1);
});

it('bounds a resumed inventory by its current work grant and the first grant remaining across pages', async () => {
  const warp = await open(await repository());
  for (const writer of ['a', 'b']) {
    retained(await warp.as(writer).execute([1, 2, 3, 4].map(i => intent.entity.add({
      subject: writer + i, properties: { title: writer + i },
    }))));
  }
  const budget = (work: number) => ReadBudget.of({ records: 64, bytes: 10000, work });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities();
  const first = await query.withBudget(budget(6)).page(PageSize.of(1)).read();
  const a = await first.receipt;
  expect(a.records).toBe(4);
  const narrow = await query.withBudget(budget(1)).page(PageSize.of(4)).resume(continuedInventoryPage(a)).read();
  const b = await narrow.receipt;
  expect(b).toMatchObject({ status: 'completed', records: 1, aggregate: { records: 5 } });
  const wider = await query.withBudget(budget(64)).page(PageSize.of(4)).resume(continuedInventoryPage(b)).read();
  expect(await wider.receipt).toMatchObject({ status: 'budget-exhausted', records: 1, aggregate: { records: 6 } });
});
