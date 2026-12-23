import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, ObserverIdentity, Optic, Purpose, ReadBudget, TraversalAperture, TraversalDirection, WarpTraversalReadGrant } from '../../../index.ts';
import { WARP_WRITER_LIMIT } from '../../../src/application/WarpWriteComposition.ts';
import WarpAccessDenied from '../../../src/domain/api/WarpAccessDenied.ts';
import WarpWriteGrant from '../../../src/domain/api/WarpWriteGrant.ts';
import type WarpWriteRequest from '../../../src/domain/api/WarpWriteRequest.ts';
import CapturedConeBasis from '../../../src/domain/services/cone/CapturedConeBasis.ts';
import { SWEEP_LIMIT } from '../../../src/domain/services/write/ConeWriteRecovery.ts';
import WriterFrontierLimit from '../../../src/domain/services/write/WriterFrontierLimit.ts';
import GitWriteAttemptJournalAdapter from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitWritePublicationHistoryAdapter from '../../../src/infrastructure/adapters/GitWritePublicationHistoryAdapter.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

/** A fixed composition clock: no write here may depend on host time. */
const CLOCK = (): number => 1_000;

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture.disposeWarpFixtures();
});

describe('Warp write composition (#1075)', () => {
  it('binds the inventory ordering key to the retained admission through the configured crypto port', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });
    fixture.retained(await warp.as('alice').execute(intent.entity.add({ subject: 'task', properties: { title: 'Ready' } })));
    const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
      .forPurpose(Purpose.of('inventory', 'display', 1)).entities();
    const first = await Array.fromAsync(await query.read());
    expect(first).toMatchObject([{ representation: { subject: 'task' }, ordering: { key: expect.stringMatching(/^admission:[a-f0-9]{64}$/u) } }]);
    expect(await Array.fromAsync(await query.read())).toEqual(first);
  });

  it('keeps protected cone reads closed for depth-zero traversal and for a positive-depth grant restricted by label', async () => {
    const access = new fixture.TestAccess();
    const grant = (labels?: readonly string[]): WarpTraversalReadGrant => new WarpTraversalReadGrant({
      authority: 'test:reader', budget: ReadBudget.of({ records: 64, bytes: 4096, work: 1 }),
      aperture: TraversalAperture.of({ origin: 'n', maxDepth: 3, direction: TraversalDirection.BOTH, ...(labels === undefined ? {} : { labels }) }),
    });
    const authorize = vi.spyOn(access, 'authorizeRead').mockResolvedValueOnce(grant()).mockResolvedValueOnce(grant(['links'])).mockResolvedValue(grant());
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, access);
    fixture.retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'n' }), intent.node.add({ subject: 'm' }),
      intent.edge.add({ from: 'n', to: 'm', label: 'links' }),
    ]));
    const basis = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readBasisAt');
    const records = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readRecords');
    const optic = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
      .forPurpose(Purpose.of('todos', 'display', 1)).node('n');

    const empty = await optic.traverse({ maxDepth: 0 }).read();
    const unavailable = await optic.traverse({ maxDepth: 1, labels: ['links'] }).read();
    expect(await empty.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 0, bytes: 0 });
    expect(await unavailable.receipt).toMatchObject({
      status: 'refused', cause: 'access-denied: traversal grants restricted by edge label are unavailable', records: 0, bytes: 0,
    });
    expect(authorize.mock.calls.map(([request]) => request.revision)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/u), expect.stringMatching(/^[0-9a-f]{64}$/u)]);
    expect(basis).not.toHaveBeenCalled();
    expect(records).not.toHaveBeenCalled();

    // The same request under a grant of every label is read (#1437): the origin and one reading.
    const walked = await optic.traverse({ maxDepth: 1, labels: ['links'] }).read();
    expect(await Array.fromAsync(walked)).toMatchObject([{ from: 'n', to: 'm', label: 'links', depth: 1, present: true }]);
    expect(await walked.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 2 });
    expect(records).toHaveBeenCalled();
  });

  it('binds a traversal request to the live writer tip before asking for access', async () => {
    const access = new fixture.TestAccess(['reader']);
    const authorize = vi.spyOn(access, 'authorizeRead');
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK }, access);
    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));
    const tip = fixture.tip(path, 'alice');
    expect(tip).toMatch(/^[0-9a-f]{40}$/u);
    const expected = await CapturedConeBasis.of(new NodeCryptoAdapter(), fixture.GRAPH, {
      seedRevision: null, tips: new Map([['alice', tip ?? '']]),
    });

    const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
      .forPurpose(Purpose.of('todos', 'display', 1)).node('n').traverse({ maxDepth: 1 }).read();

    expect(await observation.receipt).toMatchObject({ status: 'refused', records: 0 });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize.mock.calls[0]?.[0].revision).toBe(expected.identity);
  });

  it('checks every write against the 4,096-writer frontier limit', async () => {
    const refusal = vi.spyOn(WriterFrontierLimit.prototype, 'refusal');
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(refusal).toHaveBeenCalledWith('alice', expect.anything());
    expect(refusal.mock.contexts.map((limit) => limit instanceof WriterFrontierLimit && limit.writers))
      .toEqual([WARP_WRITER_LIMIT]);
    expect(WARP_WRITER_LIMIT).toBe(4096);
  });

  it('checks writes against the writer limit a test override sets (#1329)', async () => {
    const refusal = vi.spyOn(WriterFrontierLimit.prototype, 'refusal');
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK, writers: 2 });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(refusal.mock.contexts.map((limit) => limit instanceof WriterFrontierLimit && limit.writers)).toEqual([2]);
  });

  it('refuses the second new writer at an overridden writer limit of 1, and lets the first keep writing (#1329)', async () => {
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK, writers: 1 });
    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'first' })));

    const refused = fixture.unpublished(await warp.as('bob').execute(intent.node.add({ subject: 'refused' })));

    expect(refused.cause).toBe('writer-limit-reached');
    expect(fixture.tip(path, 'bob')).toBeNull();
    expect(fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'again' }))).writer).toBe('alice');
  });

  it('sweeps a page of the 64 pending attempts the production composition reads', async () => {
    const list = vi.spyOn(GitWriteAttemptJournalAdapter.prototype, 'list');

    await fixture.openSwept(await fixture.repository(), { clock: CLOCK });

    expect(list.mock.calls).toEqual([[SWEEP_LIMIT]]);
    expect(SWEEP_LIMIT).toBe(64);
  });

  it('sweeps the page a test override sets (#1341)', async () => {
    const list = vi.spyOn(GitWriteAttemptJournalAdapter.prototype, 'list');

    await fixture.openSwept(await fixture.repository(), { clock: CLOCK, sweepPage: 2 });

    expect(list.mock.calls).toEqual([[2]]);
  });

  it('proves a publication through the Git publication history adapter', async () => {
    const getNodeInfo = vi.spyOn(GitWritePublicationHistoryAdapter.prototype, 'getNodeInfo');
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(getNodeInfo).toHaveBeenCalledWith(fixture.tip(path, 'alice'));
  });
});

/** An access port that answers writes with a value that is neither a grant nor a denial. */
class NonGrantAccess extends fixture.TestAccess {
  override authorizeWrite(): Promise<WarpWriteGrant | WarpAccessDenied> {
    // @ts-expect-error A JavaScript access port can return a value that is neither a grant nor a denial.
    return Promise.resolve({ notAGrant: true });
  }
}

describe('Warp write attempts and staging by grant (#1074)', () => {
  it('lists the attempts a writer can reconcile, and only that writer\'s', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });
    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    const listed = await warp.as('alice').attempts();

    expect(listed).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/u)]);
    const [attempt = ''] = Array.isArray(listed) ? listed : [];
    expect(fixture.retained(await warp.as('alice').reconcile(attempt)).writer).toBe('alice');
    expect(await warp.as('bob').attempts()).toEqual([]);
  });

  it('gives a denied writer its denial and nothing of any attempt', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new fixture.TestAccess(['mallory']));

    expect(await warp.as('mallory').attempts()).toEqual(new WarpAccessDenied('this writer may not write'));
    expect(await warp.as('mallory').reconcile('0'.repeat(32))).toBeNull();
    expect(await warp.as('mallory').stage('text')).toEqual(new WarpAccessDenied('this writer may not write'));
  });

  it('refuses to stage content larger than the grant budget', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });

    expect(await warp.as('alice').stage('x'.repeat(1024 * 1024 + 1))).toEqual(new WarpAccessDenied('budget-exhausted'));
  });

  it('treats an access answer that is not a grant as a denial', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new NonGrantAccess());

    expect(await warp.as('alice').attempts()).toEqual(new WarpAccessDenied('the access boundary gave no grant'));
  });
});

/** An access port that grants the first write it is asked about, then answers each later ask with `later`. */
class ChangingAccess extends fixture.TestAccess {
  readonly #later: () => WarpWriteGrant | WarpAccessDenied;
  #asked = 0;

  constructor(later: () => WarpWriteGrant | WarpAccessDenied) {
    super();
    this.#later = later;
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant | WarpAccessDenied> {
    this.#asked += 1;
    return this.#asked === 1 ? super.authorizeWrite(request) : Promise.resolve(this.#later());
  }
}

describe('Warp write authority at submission and at arming (#1074)', () => {
  it('refuses a denied writer\'s write with the access port\'s cause, and publishes nothing', async () => {
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK }, new fixture.TestAccess(['mallory']));

    expect(fixture.unpublished(await warp.as('mallory').execute(intent.node.add({ subject: 'n' }))).cause)
      .toBe('access-denied: this writer may not write');
    expect(fixture.tip(path, 'mallory')).toBeNull();
  });

  it('refuses a write whose access answer is not a grant, as a denial', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new NonGrantAccess());

    expect(fixture.unpublished(await warp.as('alice').execute(intent.node.add({ subject: 'n' }))).cause)
      .toBe('access-denied: the access boundary gave no grant');
  });

  it('refuses a write whose grant changed before it could arm', async () => {
    const access = new ChangingAccess(() => new WarpWriteGrant({ authority: 'test:another', budget: { records: 9, bytes: 9999, work: 9 } }));
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, access);

    expect(fixture.unpublished(await warp.as('alice').execute(intent.node.add({ subject: 'n' }))).cause).toBe('authority-changed');
  });

  it('refuses a write whose authority was revoked before it could arm', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new ChangingAccess(() => new WarpAccessDenied('grant expired')));

    expect(fixture.unpublished(await warp.as('alice').execute(intent.node.add({ subject: 'n' }))).cause).toBe('access-denied: grant expired');
  });
});
