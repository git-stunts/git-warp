import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import ConeHistoryGenerator from '../../helpers/ConeHistoryGenerator.ts';
import itemAt from './ListItem.ts';
import SeededPicker from './SeededPicker.ts';
import { WARP_WRITER_LIMIT } from '../../../src/application/WarpWriteComposition.ts';
import EdgeUpsertHistory, { edgeUpsertOperation } from './EdgeUpsertHistory.ts';
import HubHistory, { EXISTING_WRITER_WRITES } from './HubHistory.ts';
import MarginsHistory from './MarginsHistory.ts';
import PatchMint from './PatchMint.ts';
import SelectionWorkload from './SelectionWorkload.ts';

const SEED = 816;
const WINDOW = 2_000;
const F1_WRITER = 'w_0000000000000000000000000f1';
const F1_LABELS = ['knows', 'likes', 'owns', 'cites'];
const HISTORY_PATCHES = 2_000;

/**
 * F1 (#816 S1): one writer; each patch adds a node, 0 to 3 edges to earlier
 * nodes (four labels) and 2 properties, and every 20th patch also removes an
 * earlier node. The patches are the same as the S1 and S2 measurements.
 */
function* f1Patches(patches: number): Generator<PatchEntry> {
  const picker = new SeededPicker(SEED);
  const mint = new PatchMint();
  const nodes: Array<{ readonly id: string; readonly dot: string }> = [];
  for (let index = 0; index < patches; index += 1) {
    const id = `node-${String(index)}`;
    const dot = mint.dot(F1_WRITER);
    const ops: PatchOp[] = [new NodeAdd(id, dot)];
    const edges = nodes.length === 0 ? 0 : picker.nextInt(0, 4);
    for (let edge = 0; edge < edges; edge += 1) {
      const edgeDot = mint.dot(F1_WRITER);
      const target = picker.pick(nodes);
      ops.push(new EdgeAdd({ from: id, to: target.id, label: picker.pick(F1_LABELS), dot: edgeDot }));
    }
    ops.push(new NodePropSet(id, 'title', `title ${String(index)}`), new NodePropSet(id, 'rank', index));
    if (index % 20 === 19 && nodes.length > 1) {
      const victim = itemAt(nodes.splice(picker.nextInt(0, nodes.length - 1), 1), 0);
      ops.push(new NodeRemove(victim.id, [victim.dot]));
    }
    nodes.push({ id, dot: Dot.encode(dot) });
    yield mint.patch(F1_WRITER, ops);
  }
}

/** The multi-writer history of the S1 record counts: 8 writers, syncs, removes, edge properties; every patch measured. */
function historyPatches(): readonly PatchEntry[] {
  const history = new ConeHistoryGenerator(SEED, { writers: 8, patches: HISTORY_PATCHES, nodes: 64, maxOps: 4, syncChance: 0.3 }).generate();
  return [...history.chains.values()].flat();
}

/**
 * The workloads the cost displacement ledger measures, by name. The hub
 * workloads are worst-case diagnostics and regression fixtures (#816 ruling
 * of 2026-12-03):
 * - `hub-newcomer-legal`: 4,095 writers point into one hub, then a writer that
 *   sorts first joins; the clone then holds WARP_WRITER_LIMIT writers, the most
 *   that local writes allow.
 * - `hub-first-writer`: the same with 4,096 listed writers. Local writes refuse
 *   a 4,097th writer, but sync can bring more, up to the frontier byte limit.
 * - `hub-existing-writer`: after that newcomer, writers already listed keep
 *   writing into the hub; every one of those writes is measured.
 * - `hub-successive-newcomers`: 4,096 writers join one by one, each sorting
 *   first; every join is measured, so the window total is the cumulative cost.
 */
export function selectionWorkloads(f1Count = 30_000): readonly SelectionWorkload[] {
  return Object.freeze([
    new SelectionWorkload({ name: 'f1', role: 'representative', window: Math.min(WINDOW, f1Count), patches: () => f1Patches(f1Count) }),
    new SelectionWorkload({ name: 'history-8w', role: 'representative', window: HISTORY_PATCHES, patches: historyPatches }),
    new SelectionWorkload({ name: 'margins', role: 'representative', window: WINDOW, patches: () => new MarginsHistory(SEED, WINDOW).patches() }),
    new SelectionWorkload({
      name: 'edge-upsert', role: 'representative', window: WINDOW, patches: () => new EdgeUpsertHistory(SEED, WINDOW).patches(), operationOf: edgeUpsertOperation,
    }),
    new SelectionWorkload({ name: 'hub-newcomer-legal', role: 'worst-case', window: 1, patches: () => new HubHistory().newcomer(WARP_WRITER_LIMIT - 1) }),
    new SelectionWorkload({ name: 'hub-first-writer', role: 'worst-case', window: 1, patches: () => new HubHistory().newcomer(WARP_WRITER_LIMIT) }),
    new SelectionWorkload({
      name: 'hub-existing-writer', role: 'worst-case', window: EXISTING_WRITER_WRITES, patches: () => new HubHistory().existingWriters(WARP_WRITER_LIMIT),
    }),
    new SelectionWorkload({
      name: 'hub-successive-newcomers', role: 'worst-case', window: WARP_WRITER_LIMIT, patches: () => new HubHistory().successiveNewcomers(WARP_WRITER_LIMIT),
    }),
  ]);
}
