import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import ConeHistoryGenerator from '../../helpers/ConeHistoryGenerator.ts';
import { createRng } from '../../helpers/seededRng.ts';
import MarginsHistory from './MarginsHistory.ts';
import PatchMint from './PatchMint.ts';
import SelectionWorkload from './SelectionWorkload.ts';

const SEED = 816;
const WINDOW = 2_000;
const F1_WRITER = 'w_0000000000000000000000000f1';
const F1_LABELS = ['knows', 'likes', 'owns', 'cites'];
const HUB_WRITERS = 4_096;
const HISTORY_PATCHES = 2_000;

/**
 * F1 (#816 S1): one writer; each patch adds a node, 0 to 3 edges to earlier
 * nodes (four labels) and 2 properties, and every 20th patch also removes an
 * earlier node. The patches are the same as the S1 and S2 measurements.
 */
function* f1Patches(patches: number): Generator<PatchEntry> {
  const rng = createRng(SEED);
  const mint = new PatchMint();
  const nodes: Array<{ readonly id: string; readonly dot: string }> = [];
  for (let index = 0; index < patches; index += 1) {
    const id = `node-${String(index)}`;
    const dot = mint.dot(F1_WRITER);
    const ops: PatchOp[] = [new NodeAdd(id, dot)];
    const edges = nodes.length === 0 ? 0 : rng.nextInt(0, 4);
    for (let edge = 0; edge < edges; edge += 1) {
      const edgeDot = mint.dot(F1_WRITER);
      const target = nodes[rng.nextInt(0, nodes.length)];
      if (target !== undefined) {
        ops.push(new EdgeAdd({ from: id, to: target.id, label: F1_LABELS[rng.nextInt(0, F1_LABELS.length)] ?? 'knows', dot: edgeDot }));
      }
    }
    ops.push(new NodePropSet(id, 'title', `title ${String(index)}`), new NodePropSet(id, 'rank', index));
    if (index % 20 === 19 && nodes.length > 1) {
      const [victim] = nodes.splice(rng.nextInt(0, nodes.length - 1), 1);
      if (victim !== undefined) {
        ops.push(new NodeRemove(victim.id, [victim.dot]));
      }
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

/** A writer id of the generated form (`w_` and 26 base32 digits) that sorts at `index`. */
function hubWriter(index: number): string {
  return `w_${index.toString(32).padStart(26, '0')}`;
}

/**
 * The hub directory worst case: 4,096 writers each add one edge into one hub
 * node under one label, then a new writer that sorts before all of them adds
 * its first edge into the hub. Only that last write is measured.
 */
function* hubPatches(): Generator<PatchEntry> {
  const mint = new PatchMint();
  const first = hubWriter(0);
  yield mint.patch(hubWriter(1), [new NodeAdd('hub', mint.dot(hubWriter(1)))]);
  for (let index = 1; index <= HUB_WRITERS; index += 1) {
    const writer = hubWriter(index);
    yield mint.patch(writer, [new EdgeAdd({ from: `n-${String(index)}`, to: 'hub', label: 'cites', dot: mint.dot(writer) })]);
  }
  yield mint.patch(first, [new EdgeAdd({ from: 'n-0', to: 'hub', label: 'cites', dot: mint.dot(first) })]);
}

/** The workloads the cost displacement ledger measures, by name. */
export function selectionWorkloads(f1Count = 30_000): readonly SelectionWorkload[] {
  return Object.freeze([
    new SelectionWorkload({ name: 'f1', role: 'representative', window: Math.min(WINDOW, f1Count), patches: () => f1Patches(f1Count) }),
    new SelectionWorkload({ name: 'history-8w', role: 'representative', window: HISTORY_PATCHES, patches: historyPatches }),
    new SelectionWorkload({ name: 'margins', role: 'representative', window: WINDOW, patches: () => new MarginsHistory(SEED, WINDOW).patches() }),
    new SelectionWorkload({ name: 'hub-first-writer', role: 'worst-case', window: 1, patches: hubPatches }),
  ]);
}
