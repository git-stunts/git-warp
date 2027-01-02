import type { PresenceCriteriaFields } from '../../src/domain/api/PresenceCriteria.ts';
import CompleteCoverage from '../../src/domain/api/CompleteCoverage.ts';
import EdgeSelection from '../../src/domain/api/EdgeSelection.ts';
import NodeSelection from '../../src/domain/api/NodeSelection.ts';
import OpticEdgeReading from '../../src/domain/api/OpticEdgeReading.ts';
import type OpticReading from '../../src/domain/api/OpticReading.ts';
import ConeFrontier from '../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../src/domain/services/cone/ConeLaneBasis.ts';
import type { ConeDotSet } from '../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../src/domain/services/KeyCodec.ts';
import ConeSelectionPager from '../../src/domain/services/read/ConeSelectionPager.ts';
import EdgeSelectionPlan from '../../src/domain/services/read/EdgeSelectionPlan.ts';
import NodeSelectionPlan from '../../src/domain/services/read/NodeSelectionPlan.ts';
import ReadMeter from '../../src/domain/services/read/ReadMeter.ts';
import SelectionCursor from '../../src/domain/services/read/SelectionCursor.ts';
import type ConeRecordStorePort from '../../src/ports/ConeRecordStorePort.ts';
import coneBasisFixture from './coneBasisFixture.ts';
import MemoryConeFeed from './MemoryConeFeed.ts';

const AMPLE = 1_000_000;

/**
 * The node ids or edge keys that the production selection read (#816 S4) gives at `root`,
 * sorted, from one page that holds them all.
 */
export default async function selectedIds(at: { readonly store: ConeRecordStorePort; readonly root: ConeRoot }, set: ConeDotSet, criteria: PresenceCriteriaFields): Promise<string[]> {
  const lane = { cone: ConeLaneBasis.ofLane({ lane: 'graph', store: at.store, feed: new MemoryConeFeed('graph') }), basis: coneBasisFixture(at.root, ConeFrontier.empty()) };
  const pager = set === 'node'
    ? new ConeSelectionPager<OpticReading | OpticEdgeReading>({ ...lane, plan: new NodeSelectionPlan(NodeSelection.of(criteria)) })
    : new ConeSelectionPager<OpticReading | OpticEdgeReading>({ ...lane, plan: new EdgeSelectionPlan(EdgeSelection.of(criteria)) });
  const page = pager.page(SelectionCursor.START, AMPLE, new ReadMeter(AMPLE, AMPLE));
  const ids: string[] = [];
  let next = await page.next();
  while (next.done !== true) {
    ids.push(idOf(next.value));
    next = await page.next();
  }
  if (next.value !== CompleteCoverage.INSTANCE) {
    throw new RangeError('the selection does not fit one ample page');
  }
  return ids.sort();
}

function idOf(reading: OpticReading | OpticEdgeReading): string {
  return reading instanceof OpticEdgeReading ? encodeEdgeKey(reading.from, reading.to, reading.label) : reading.subject;
}
