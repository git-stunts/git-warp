/**
 * #1310 (F-29 of PR #1272, ruling issuecomment-7414903894): a published cone
 * basis carries a mark that says whether it holds owned graph reference
 * facts. While owned admission is closed, a cone advance refuses a marked
 * basis with `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, also when no writer is
 * behind, and the check reads no records. An open cone still reads it.
 */

import { describe, expect, it } from 'vitest';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import type { OpticAnswer } from '../../../../../src/domain/api/OpticAnswer.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestCurrent from '../../../../../src/domain/services/cone/ConeIngestCurrent.ts';
import type ConeIngestOutcome from '../../../../../src/domain/services/cone/ConeIngestOutcome.ts';
import ConeIngestObstructed from '../../../../../src/domain/services/cone/ConeIngestObstructed.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeOwnedReferenceMark from '../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import type StoredConeBasis from '../../../../../src/domain/services/cone/StoredConeBasis.ts';
import OwnedReferenceMarkObstruction from '../../../../../src/domain/services/OwnedReferenceMarkObstruction.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import type ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import { buildConeRetainedRef } from '../../../../../src/domain/utils/ConeRefLayout.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import RetainedGraphManifestReader from '../../../../helpers/retained/RetainedGraphManifestReader.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const LANE = 'main';
const ITEM = 'item-1';
const OTHER = 'item-2';
const HEAD = ConeBasisHead.forLane(LANE);
const ADMISSION_CLOSED = 'E_GRAPH_REFERENCE_ADMISSION_CLOSED';
const GRANT = new WarpReadGrant({ authority: 'auth-1', budget: ReadBudget.of({ records: 5, bytes: 4096, work: 10 }) });

class GrantingReadAccess extends WarpAccessPort {
  override authorizeRead(): Promise<WarpReadGrant> {
    return Promise.resolve(GRANT);
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read-only'));
  }
}

/** A lane with ITEM and OTHER, then one patch of `mallory` that sets ITEM's color and attaches `reference` on ITEM. */
function laneWithAttach(reference: ReturnType<typeof owned> | ReturnType<typeof live>): MemoryConeFeed {
  const feed = new MemoryConeFeed(LANE);
  const seed = writer('seed', WarpState.empty()).addNode(ITEM).addNode(OTHER);
  feed.append('seed', [...seed.build().ops]);
  const base = apply(WarpState.empty(), written(seed));
  feed.append('mallory', [...writer('mallory', base).setProperty(ITEM, 'color', 'attached').attachReference(node(ITEM), SLOT_NAME, reference).build().ops]);
  return feed;
}

function cone(store: InMemoryConeRecordStore, feed: MemoryConeFeed, admission?: ReferenceAdmissionPolicy): ConeLaneBasis {
  return ConeLaneBasis.ofLane({ store, feed, lane: LANE, ...(admission === undefined ? {} : { admission }) });
}

/** A store whose lane basis an open cone folded over an owned attach. */
async function openFolded(): Promise<{ readonly store: InMemoryConeRecordStore; readonly feed: MemoryConeFeed; readonly basis: ConeBasis }> {
  const store = new InMemoryConeRecordStore();
  const feed = laneWithAttach(owned('team/child'));
  const basis = await cone(store, feed, OPEN_ADMISSION).advance();
  if (!(basis instanceof ConeBasis)) {
    throw new Error('expected the open cone to fold the owned attach');
  }
  return { store, feed, basis };
}

function expectAdmissionClosed(outcome: ConeIngestOutcome): void {
  expect(outcome).toBeInstanceOf(ConeIngestObstructed);
  const obstruction = outcome instanceof ConeIngestObstructed ? outcome.obstruction : null;
  expect(obstruction).toBeInstanceOf(ConeOwnedReferenceObstruction);
  expect(obstruction instanceof ConeOwnedReferenceObstruction ? obstruction.code : null).toBe(ADMISSION_CLOSED);
}

describe('cone basis owned-reference mark (#1310)', () => {
  it('is part of the basis value and refuses a look-alike mark', () => {
    const unmarked = ConeBasis.empty();
    expect(unmarked.ownedReferences).toBe(ConeOwnedReferenceMark.NONE);
    expect(unmarked.equals(new ConeBasis({ root: unmarked.root, frontier: unmarked.frontier, ownedReferences: ConeOwnedReferenceMark.HELD, witness: unmarked.witness }))).toBe(false);
    // A structural impostor type-checks as a mark; the constructor refuses it at runtime.
    expect(() => new ConeBasis({ root: unmarked.root, frontier: unmarked.frontier, ownedReferences: { holdsOwnedFacts: true }, witness: unmarked.witness })).toThrow('needs an owned-reference mark');
  });

  it('marks the basis an open cone folds over an owned attach', async () => {
    const { basis } = await openFolded();
    expect(basis.ownedReferences).toBe(ConeOwnedReferenceMark.HELD);
  });

  it('refuses a marked basis with no writer behind while closed, and reads no records (F-29)', async () => {
    const { store, feed } = await openFolded();
    const readsBefore = store.recordReads;

    expectAdmissionClosed(await cone(store, feed).refresh());
    expect(store.recordReads).toBe(readsBefore);
  });

  it('names the refused basis, and needs one', async () => {
    const { store, feed } = await openFolded();
    const outcome = await cone(store, feed).refresh();
    const obstruction = outcome instanceof ConeIngestObstructed ? outcome.obstruction : null;

    expect(obstruction instanceof ConeOwnedReferenceObstruction ? obstruction.refusal : null).toBeInstanceOf(OwnedReferenceMarkObstruction);
    expect(obstruction?.describe()).toContain(`cone basis ${HEAD.ref()} holds owned graph reference facts`);
    expect(() => new OwnedReferenceMarkObstruction({ basis: '' })).toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_INVALID' }));
  });

  it('refuses a look-alike refusal in the cone obstruction', () => {
    const real = new OwnedReferenceMarkObstruction({ basis: 'cone basis x' });
    const lookAlike = Object.freeze({ basis: real.basis, describe: () => real.describe(), toError: () => real.toError() });

    expect(() => new ConeOwnedReferenceObstruction(lookAlike)).toThrow(ConeRecordError);
    expect(() => new ConeOwnedReferenceObstruction(lookAlike)).toThrow('A cone owned-reference obstruction needs an owned-reference refusal');
  });

  it('refuses a marked basis before it folds a later admissible patch, and publishes nothing', async () => {
    const { store, feed } = await openFolded();
    const published = await store.readBasis(HEAD);
    feed.append('seed', [...writer('seed', WarpState.empty()).addNode('item-3').build().ops]);

    expectAdmissionClosed(await cone(store, feed).refresh());
    expect(await store.readBasis(HEAD)).toBe(published);
  });

  it('refuses a marked basis on the commit-time fold', async () => {
    const { store, feed, basis } = await openFolded();
    const parentSha = basis.frontier.position('seed')?.sha ?? null;
    const entry = feed.append('seed', [...writer('seed', WarpState.empty()).addNode('item-3').build().ops]);

    const settled = await cone(store, feed).foldCommitted(entry, parentSha);
    expect(settled).toBeInstanceOf(ConeOwnedReferenceObstruction);
  });

  it('keeps the mark when a later open fold touches only other records', async () => {
    const { store, feed } = await openFolded();
    feed.append('seed', [...writer('seed', WarpState.empty()).setProperty(OTHER, 'color', 'unrelated').build().ops]);

    const outcome = await cone(store, feed, OPEN_ADMISSION).refresh();
    expect(outcome).toBeInstanceOf(ConeIngestAdvanced);
    expect(outcome instanceof ConeIngestAdvanced ? outcome.stored.basis.ownedReferences : null).toBe(ConeOwnedReferenceMark.HELD);
  });

  it('lets an open cone read a marked basis', async () => {
    const { store, feed } = await openFolded();
    expect(await cone(store, feed, OPEN_ADMISSION).refresh()).toBeInstanceOf(ConeIngestCurrent);
  });

  it('reads an intact basis normally while closed; a live attach leaves it unmarked', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = laneWithAttach(live('team/live'));
    const basis = await cone(store, feed).advance();

    expect(basis).toBeInstanceOf(ConeBasis);
    expect(basis instanceof ConeBasis ? basis.ownedReferences : null).toBe(ConeOwnedReferenceMark.NONE);
    expect(await cone(store, feed).refresh()).toBeInstanceOf(ConeIngestCurrent);
  });

  it('fails a closed cone read over a marked basis with the admission code', async () => {
    const { store, feed } = await openFolded();
    const closed = cone(store, feed);
    const executor = new ConeReadExecutor({ graph: 'graph-1', access: new GrantingReadAccess(), cone: async () => await Promise.resolve(closed) });

    const observation = await executor.read({
      observer: ObserverIdentity.of('audit', 'agent-1'), purpose: Purpose.of('audit', 'investigation', 1), budget: null,
      question: new NodePropertyQuestion(ITEM, 'color'),
    });
    const readings: OpticAnswer[] = [];
    for await (const reading of observation) {
      readings.push(reading);
    }
    const receipt = await observation.receipt;

    expect(readings).toEqual([]);
    expect(receipt.status).toBe('failed');
    expect(receipt.cause).toBe(ADMISSION_CLOSED);
    expect(receipt instanceof FailedObservationReceipt ? receipt.repairHints.map((hint) => hint.code) : null).toEqual(['await_owned_reference_admission']);
  });
});

/** A store whose marked lane basis an open cone folded and then retained. */
async function openRetained(): Promise<{
  readonly store: InMemoryConeRecordStore;
  readonly feed: MemoryConeFeed;
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis;
}> {
  const folded = await openFolded();
  await cone(folded.store, folded.feed, OPEN_ADMISSION).capture();
  const [stored] = await folded.store.readRetainedBases(LANE);
  if (stored === undefined) {
    throw new Error('expected the open cone to retain its basis');
  }
  return { ...folded, stored };
}

/** Both orders of one marked and one unmarked retained basis, oldest first. */
const RETAINED_ORDERS: readonly { readonly order: string; readonly marks: readonly ConeOwnedReferenceMark[] }[] = [
  { order: 'unmarked then marked', marks: [ConeOwnedReferenceMark.NONE, ConeOwnedReferenceMark.HELD] },
  { order: 'marked then unmarked', marks: [ConeOwnedReferenceMark.HELD, ConeOwnedReferenceMark.NONE] },
];

/**
 * A store that retains two bases of LANE with `marks`, oldest first: the lane's
 * own basis, which holds an owned attach, and the basis a strand was forked
 * from before that attach. Both captures share the lane's one retained list.
 */
async function openRetainedBoth(marks: readonly ConeOwnedReferenceMark[]): Promise<{
  readonly store: InMemoryConeRecordStore;
  readonly feed: MemoryConeFeed;
  readonly marked: StoredConeBasis;
}> {
  const { store, feed, basis } = await openFolded();
  const lane = cone(store, feed, OPEN_ADMISSION);
  const baseFrontier = new Map([['seed', basis.writerHeads().get('seed') ?? '']]);
  const strandBase = ConeLaneBasis.ofStrandBase({ store, feed, lane: LANE, strandId: 'a'.repeat(64), baseFrontier });
  for (const mark of marks) {
    await (mark.holdsOwnedFacts ? lane : strandBase).capture();
  }
  const retained = await store.readRetainedBases(LANE);
  expect(retained.map((stored) => stored.basis.ownedReferences)).toEqual(marks);
  const marked = retained.find((stored) => stored.basis.ownedReferences.holdsOwnedFacts);
  if (marked === undefined) {
    throw new Error('expected a marked retained basis');
  }
  return { store, feed, marked };
}

/** The name the readers give the retained basis `stored` of LANE. */
function retainedName(stored: StoredConeBasis): string {
  return `retained cone basis ${stored.revision} of ${buildConeRetainedRef(LANE)}`;
}

/**
 * #1352 (F-7 of case BS-1340-R1): the two readers that answer a saved cone
 * basis without an advance check the same mark before they admit it. They are
 * the lane's retained-basis listing and the retained graph manifest reader.
 * No production code calls either of them yet.
 */
describe('retained-basis readers and the owned-reference mark (#1352)', () => {
  it('refuses the retained-basis listing over a marked basis while closed, and reads no records', async () => {
    const { store, feed, stored } = await openRetained();
    const readsBefore = store.recordReads;

    const listed = await cone(store, feed).retainedBases();

    expect(listed).toBeInstanceOf(ConeOwnedReferenceObstruction);
    const obstruction = listed instanceof ConeOwnedReferenceObstruction ? listed : null;
    expect(obstruction?.code).toBe(ADMISSION_CLOSED);
    expect(obstruction?.refusal).toBeInstanceOf(OwnedReferenceMarkObstruction);
    expect(obstruction?.describe()).toContain(`${retainedName(stored)} holds owned graph reference facts`);
    expect(store.recordReads).toBe(readsBefore);
  });

  it.each(RETAINED_ORDERS)('refuses the whole listing over $order retained bases while closed, and names the marked one', async ({ marks }) => {
    const { store, feed, marked } = await openRetainedBoth(marks);

    const listed = await cone(store, feed).retainedBases();

    expect(listed).toBeInstanceOf(ConeOwnedReferenceObstruction);
    expect(listed instanceof ConeOwnedReferenceObstruction ? listed.describe() : null).toContain(retainedName(marked));
  });

  it.each(RETAINED_ORDERS)('refuses every manifest over $order retained bases while closed, and names the marked one', async ({ marks }) => {
    const { store, marked } = await openRetainedBoth(marks);

    await expect(new RetainedGraphManifestReader({ store }).retained(LANE)).rejects.toMatchObject({
      code: ADMISSION_CLOSED,
      message: expect.stringContaining(retainedName(marked)),
    });
  });

  it('lists a marked retained basis for an open cone', async () => {
    const { store, feed, basis } = await openRetained();

    const listed = await cone(store, feed, OPEN_ADMISSION).retainedBases();

    expect(listed instanceof ConeOwnedReferenceObstruction ? null : listed.map((entry) => entry.equals(basis))).toEqual([true]);
  });

  it('lists an unmarked retained basis while closed', async () => {
    const store = new InMemoryConeRecordStore();
    const closed = cone(store, laneWithAttach(live('team/live')));
    await closed.capture();

    const listed = await closed.retainedBases();

    expect(listed instanceof ConeOwnedReferenceObstruction ? null : listed.map((entry) => entry.ownedReferences)).toEqual([ConeOwnedReferenceMark.NONE]);
  });

  it('refuses to open a manifest over a marked head basis while closed, and reads no records', async () => {
    const { store } = await openFolded();
    const reader = new RetainedGraphManifestReader({ store });
    const readsBefore = store.recordReads;

    await expect(reader.open(HEAD)).rejects.toBeInstanceOf(GraphReferenceError);
    await expect(reader.open(HEAD)).rejects.toMatchObject({
      code: ADMISSION_CLOSED,
      message: expect.stringContaining(`cone basis ${HEAD.ref()} holds owned graph reference facts`),
    });
    expect(store.recordReads).toBe(readsBefore);
  });

  it('refuses the manifests of a marked retained basis while closed', async () => {
    const { store, stored } = await openRetained();
    const reader = new RetainedGraphManifestReader({ store });

    await expect(reader.retained(LANE)).rejects.toBeInstanceOf(GraphReferenceError);
    await expect(reader.retained(LANE)).rejects.toMatchObject({
      code: ADMISSION_CLOSED,
      message: expect.stringContaining(`${retainedName(stored)} holds owned graph reference facts`),
    });
  });

  it('opens the manifests of a marked basis for an open reader', async () => {
    const { store, basis } = await openRetained();
    const reader = new RetainedGraphManifestReader({ store, admission: OPEN_ADMISSION });

    expect((await reader.open(HEAD))?.basis.equals(basis)).toBe(true);
    expect((await reader.retained(LANE)).map((manifest) => manifest.basis.equals(basis))).toEqual([true]);
  });

  it('opens the manifests of an unmarked basis while closed', async () => {
    const store = new InMemoryConeRecordStore();
    const basis = await cone(store, laneWithAttach(live('team/live'))).capture();
    const reader = new RetainedGraphManifestReader({ store });

    expect(basis).toBeInstanceOf(ConeBasis);
    expect((await reader.open(HEAD))?.basis.ownedReferences).toBe(ConeOwnedReferenceMark.NONE);
    expect((await reader.retained(LANE)).map((manifest) => manifest.basis.ownedReferences)).toEqual([ConeOwnedReferenceMark.NONE]);
  });
});
