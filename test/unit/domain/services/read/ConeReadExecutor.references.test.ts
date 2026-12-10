/**
 * #819, Baker Street F-24: a cone read over a lane whose history holds an
 * owned graph reference fails with its own cause, the admission code
 * `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, and with no hint to rebuild the cone
 * basis. A real writer divergence keeps `cone_writer_diverged`, and a cone
 * whose policy is open folds and answers the same history.
 */

import { describe, expect, it } from 'vitest';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import type ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const LANE = 'main';
const ITEM = 'item-1';
const OBSERVER = ObserverIdentity.of('audit', 'agent-1');
const PURPOSE = Purpose.of('audit', 'investigation', 1);
const GRANT = new WarpReadGrant({ authority: 'auth-1', budget: ReadBudget.of({ records: 5, bytes: 4096, work: 10 }) });

class GrantingReadAccess extends WarpAccessPort {
  override authorizeRead(): Promise<WarpReadGrant> {
    return Promise.resolve(GRANT);
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read-only'));
  }
}

/** A lane with ITEM, then one patch of `mallory` that sets ITEM's color and attaches an owned reference on ITEM. */
function laneWithOwnedPatch(): MemoryConeFeed {
  const feed = new MemoryConeFeed(LANE);
  const seed = writer('seed', WarpState.empty()).addNode(ITEM);
  feed.append('seed', [...seed.build().ops]);
  const base = apply(WarpState.empty(), written(seed));
  const ownedPatch = writer('mallory', base).setProperty(ITEM, 'color', 'from-owned-patch').attachReference(node(ITEM), SLOT_NAME, owned('team/child'));
  feed.append('mallory', [...ownedPatch.build().ops]);
  return feed;
}

function executorOver(feed: MemoryConeFeed, admission?: ReferenceAdmissionPolicy): ConeReadExecutor {
  const store = new InMemoryConeRecordStore();
  const producer = ConeLaneBasis.ofLane({ store, feed, lane: LANE, admission: OPEN_ADMISSION });
  const cone = ConeLaneBasis.ofLane({ store, feed, lane: LANE, ...(admission === undefined ? {} : { admission }) });
  const ready = producer.advance().then(() => cone);
  return new ConeReadExecutor({ graph: 'graph-1', access: new GrantingReadAccess(), cone: async () => await ready });
}

async function readColor(executor: ConeReadExecutor) {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion(ITEM, 'color') });
  const readings: OpticReading[] = [];
  for await (const reading of observation) {
    readings.push(nodeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

describe('ConeReadExecutor over owned graph references', () => {
  it('fails with the admission code as its cause, and no rebuild hint, while the gate is closed', async () => {
    const { readings, receipt } = await readColor(executorOver(laneWithOwnedPatch()));

    expect(readings).toEqual([]);
    expect(receipt.status).toBe('failed');
    expect(receipt.cause).toBe('E_GRAPH_REFERENCE_ADMISSION_CLOSED');
    expect(receipt instanceof FailedObservationReceipt ? receipt.repairHints.map((hint) => hint.code) : null).toEqual(['await_owned_reference_admission']);
  });

  it('keeps cone_writer_diverged and its rebuild hint for a real writer divergence', async () => {
    const feed = new MemoryConeFeed(LANE);
    feed.append('alice', [...writer('alice', WarpState.empty()).addNode(ITEM).build().ops]);
    const cone = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: LANE });
    await cone.advance();
    feed.append('alice', []);
    feed.diverged.add('alice');
    const executor = new ConeReadExecutor({ graph: 'graph-1', access: new GrantingReadAccess(), cone: async () => cone });

    const { receipt } = await readColor(executor);

    expect(receipt.cause).toBe('cone_writer_diverged');
    expect(receipt instanceof FailedObservationReceipt ? receipt.repairHints.map((hint) => hint.code) : null).toEqual(['rebuild_cone_basis']);
  });

  it('folds and answers the same history when the cone policy is open', async () => {
    const { readings, receipt } = await readColor(executorOver(laneWithOwnedPatch(), OPEN_ADMISSION));

    expect(receipt.status).toBe('completed');
    expect(readings.map((reading) => reading.value)).toEqual(['from-owned-patch']);
  });
});
