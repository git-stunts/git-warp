import { afterEach, assert, expect, it, vi } from 'vitest';
import { createManyObserver, createObserver, intent, reading } from '../../../advanced.ts';
import { CompletedObservationReceipt, ObserverIdentity, Optic, Purpose, ReadBudget, StructuralObserver } from '../../../index.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationReceiptCore from '../../../src/domain/services/custody/ObservationReceiptCore.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import ObservationCustodyCborCodec from '../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import { composed, disposeWarpFixtures, git, open, repository, retained, TestAccess, unseen } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

const declaration = { id: 'docs.title', version: 1, purpose: Purpose.of('docs', 'display', 1) };
const reader = ObserverIdentity.of('person', 'reader');
const title = reading.property({ subject: 'doc', key: 'title' });

it.each(['single', 'many'])('projects every contender in a %s answer and its retained evidence', async cardinality => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'alice-secret' })]));
  await unseen(path, 'bob', patch => { patch.setProperty('doc', 'title', 'bob-secret'); });
  const scratch: string[] = [];
  let ordinal = 0;
  const decode = vi.fn(() => {
    ordinal += 1;
    scratch.splice(0, scratch.length, 'projection-' + ordinal);
    return scratch;
  });
  const witness = cardinality === 'single' ? createObserver(declaration, title, decode) : createManyObserver(declaration, () => [title], decode);
  const observation = await Optic(warp.forObserver(reader)).witness(witness).withCoordinate().read();
  const expected = { value: ['projection-1'], plurality: [{ winner: { writer: 'bob', value: ['projection-1'] }, siblings: [{ writer: 'alice', value: ['projection-2'] }] }] };
  const answers = await Array.fromAsync(observation);
  scratch.push('later caller mutation');
  expect(answers).toMatchObject([expected]);
  expect(decode.mock.calls).toEqual([['bob-secret'], ['alice-secret']]);
  const receipt = await observation.receipt;
  assert(receipt instanceof CompletedObservationReceipt && receipt.coordinate !== null);
  expect(receipt).toMatchObject({ status: 'completed', records: 1, bytes: 3 * Buffer.byteLength(JSON.stringify(['projection-1'])) });
  const coordinate = ObservationCoordinate.parse(receipt.coordinate.toString());
  assert(coordinate !== null);
  const reopened = await composed(path);
  try {
    const retainedAnswer = await (await reopened.openCustody()).resolve(coordinate);
    assert(retainedAnswer instanceof ResolvedObservation);
    const core = new ObservationCustodyCborCodec(codec).decodeCore(retainedAnswer.core());
    assert(core instanceof ObservationReceiptCore);
    const match = /"encodedReadings":\["([0-9a-f]+)"\]/u.exec(new TextDecoder().decode(core.outcome()));
    assert(match?.[1]);
    expect(codec.decode(Buffer.from(match[1], 'hex'))).toMatchObject(expected);
  } finally {
    await reopened.close();
  }
});

it('holds each delivered sequence value and its byte charge when the decoder reuses an array', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'doc', properties: { title: 'task' } })));
  const scratch: number[] = [];
  const witness = createManyObserver(declaration, () => [title, title], () => {
    scratch.push(scratch.length + 1);
    return scratch;
  });
  const observation = await Optic(warp.forObserver(reader)).witness(witness).read();
  const answers = await Array.fromAsync(observation);
  scratch.push(3);
  expect(answers).toMatchObject([{ value: [1] }, { value: [1, 2] }]);
  expect(await observation.receipt).toMatchObject({ status: 'completed', records: 2, bytes: 8 });
});

it('settles and closes the sequence producer before a pull outside the grant', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'doc', properties: { title: 'first' } })));
  const closed = vi.fn();
  const witness = createManyObserver(declaration, async function* () {
    try {
      yield await Promise.resolve(title);
      throw new Error('A second producer pull exceeded the grant');
    } finally { closed(); }
  }, () => null);
  const observation = await Optic(warp.forObserver(reader)).witness(witness)
    .withBudget(ReadBudget.of({ records: 1, work: 1, bytes: 1024 })).read();
  expect(await Array.fromAsync(observation)).toHaveLength(1);
  expect(await observation.receipt).toMatchObject({ status: 'budget-exhausted', records: 1 });
  expect(closed).toHaveBeenCalledOnce();
  const ample = await Optic(warp.forObserver(reader)).witness(witness).read();
  await expect(Array.fromAsync(ample)).rejects.toThrow('A second producer pull exceeded the grant');
  expect(closed).toHaveBeenCalledTimes(2);
});

it.each(['sequence', 'fold'])('keeps the captured %s records reachable before the first pull and releases them on completion', async kind => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'doc', properties: { title: 'original' } })));
  const witness = kind === 'sequence' ? createManyObserver(declaration, () => [title], value => value === 'original')
    : StructuralObserver.fold({ ...declaration, match: '*', expose: [], distinctions: [], initial: () => 0, update: count => count + 1, emit: count => count });
  const query = Optic(warp.forObserver(reader)).witness(witness);
  const first = await query.read();
  const records = git(path, ['rev-parse', 'refs/warp/todos/cone/head:records']);
  const pins = () => git(path, ['for-each-ref', '--format=%(objectname)', 'refs/warp-local/read-sessions']);
  expect(pins()).toBe(records);
  const remote = await repository();
  retained(await (await open(remote)).as('bob').execute(intent.entity.add({ subject: 'later', properties: { title: 'later' } })));
  const writer = 'refs/warp/todos/writers/bob';
  git(path, ['fetch', '--no-tags', remote, writer + ':' + writer]);
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed' });
  git(path, ['reflog', 'expire', '--expire=now', '--all']);
  git(path, ['gc', '--prune=now']);
  expect(await Array.fromAsync(first)).toMatchObject([{ value: kind === 'sequence' ? true : 1 }]);
  expect(await first.receipt).toMatchObject({ status: 'completed' });
  expect(pins()).toBe('');
});

it('refuses a retained projection before either contender reaches the decoder', async () => {
  const path = await repository();
  const warp = await open(path, {}, new TestAccess(['reader']));
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'doc', properties: { title: 'alice-secret' } })));
  await unseen(path, 'bob', patch => { patch.setProperty('doc', 'title', 'bob-secret'); });
  const decode = vi.fn(() => 'redacted');
  const observation = await Optic(warp.forObserver(reader)).witness(createObserver(declaration, title, decode)).withCoordinate().read();
  expect(await Array.fromAsync(observation)).toEqual([]);
  const receipt = await observation.receipt;
  expect(receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
  expect(receipt).not.toHaveProperty('coordinate');
  expect(decode).not.toHaveBeenCalled();
});

it('releases only the terminated sequence pin on cancellation and exhaustion, then releases the last pin on Warp close', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'doc', properties: { title: 'doc' } })));
  const witness = createManyObserver(declaration, () => [title, title], () => null);
  const query = Optic(warp.forObserver(reader)).witness(witness);
  const refs = () => git(path, ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions']);
  const abandoned = await query.read();
  const firstPin = refs();
  const cancelled = await query.read();
  const limited = await query.withBudget(ReadBudget.of({ work: 1, records: 1, bytes: 128 })).read();
  expect(refs().split('\n')).toHaveLength(3);
  expect(await cancelled.cancel()).toMatchObject({ status: 'cancelled', records: 0 });
  expect(refs().split('\n')).toHaveLength(2);
  expect(await limited.receipt).toMatchObject({ status: 'budget-exhausted', records: 1 });
  expect(refs()).toBe(firstPin);
  await warp.close();
  expect(await abandoned.receipt).toMatchObject({ status: 'cancelled', records: 0 });
  expect(refs()).toBe('');
});
