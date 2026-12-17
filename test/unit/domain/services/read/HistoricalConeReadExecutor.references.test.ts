/**
 * #1510: a historical cone read that is refused for an owned graph reference
 * takes its repair hints from the read hint policy, as a current read does
 * (#1052). The hint does not name the cone basis. With admission open, or on
 * a basis that holds no owned fact, the read returns the basis.
 */

import { assert, describe, expect, it } from 'vitest';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalBasisResolver from '../../../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import VerifiedDerivationRecord from '../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import HistoricalConeReadExecutor from '../../../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import { readObstructionHints } from '../../../../../src/domain/services/read/ReadOperationalFailure.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';

const LANE = 'events';
const ITEM = 'doc:1';
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 5, bytes: 4096, work: 10 }) });
const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true }));

const PLAIN_OPS: readonly PatchOp[] = [new NodeAdd(ITEM, new Dot('alice', 1)), new NodePropSet(ITEM, 'color', 'stored')];
const OWNED_ATTACH = new ReferenceAttach({
  graph: new GraphIdentity(LANE),
  owner: NodeRecord.fromLegacyNodeId(ITEM),
  slot: new AttachmentKey('child'),
  reference: owned('team/child'),
  observed: ['alice:1'],
  dots: [new Dot('alice', 2)],
});

/** Folds `ops` with admission open, stores the basis, and reads ITEM's color at that revision under `admission`. */
async function readColorAtStoredBasis(ops: readonly PatchOp[], admission?: ReferenceAdmissionPolicy) {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  const tip = feed.append('alice', [...ops]);
  const record = await new FrontierDerivationService({ lane: LANE, store, feed, admission: OPEN_ADMISSION })
    .verifyFrontier({ frontier: new Map([['alice', tip.sha]]) });
  assert(record instanceof VerifiedDerivationRecord, 'expected a stored historical basis');
  const executor = new HistoricalConeReadExecutor({
    graph: LANE,
    store,
    access: { authorizeRead: async () => await Promise.resolve(GRANT) },
    resolver: new HistoricalBasisResolver({ lane: LANE, store, verifyLaneRevision: async () => await Promise.resolve(true) }),
    ...(admission === undefined ? {} : { admission }),
  });
  const observation = await executor.read({
    target: { kind: 'revision', revision: record.revision },
    observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion(ITEM, 'color'),
  });
  const values = (await Array.fromAsync(observation)).map((answer) => nodeReadingOf(answer).value);
  return { holdsOwnedFacts: record.ownedReferences.holdsOwnedFacts, values, receipt: await observation.receipt };
}

describe('HistoricalConeReadExecutor over owned graph references (#1510)', () => {
  it('fails with the read hint policy\'s hint, which does not name the cone basis, while admission is closed', async () => {
    const { holdsOwnedFacts, values, receipt } = await readColorAtStoredBasis([...PLAIN_OPS, OWNED_ATTACH]);

    expect(holdsOwnedFacts).toBe(true);
    expect(values).toEqual([]);
    expect(receipt.status).toBe('failed');
    expect(receipt.cause).toBe('E_GRAPH_REFERENCE_ADMISSION_CLOSED');
    assert(receipt instanceof FailedObservationReceipt);
    const refusal = ReferenceAdmissionPolicy.CURRENT.markObstruction('historical cone basis');
    assert(refusal !== null, 'expected current admission to be closed');
    const policyHints = readObstructionHints(new ConeOwnedReferenceObstruction(refusal));
    expect(policyHints).toHaveLength(1);
    expect(receipt.repairHints).toEqual(policyHints);
    expect(receipt.repairHints.filter((hint) => hint.message.includes('cone basis'))).toEqual([]);
  });

  it('returns the basis that holds an owned fact when admission is open', async () => {
    const { holdsOwnedFacts, values, receipt } = await readColorAtStoredBasis([...PLAIN_OPS, OWNED_ATTACH], OPEN_ADMISSION);

    expect(holdsOwnedFacts).toBe(true);
    expect(receipt.status).toBe('completed');
    expect(values).toEqual(['stored']);
  });

  it('returns a basis with no owned fact while admission is closed', async () => {
    const { holdsOwnedFacts, values, receipt } = await readColorAtStoredBasis(PLAIN_OPS);

    expect(holdsOwnedFacts).toBe(false);
    expect(receipt.status).toBe('completed');
    expect(values).toEqual(['stored']);
  });
});
