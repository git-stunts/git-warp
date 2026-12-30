/**
 * #1120: a remove tombstones its observed dots whichever element holds them.
 *
 * Seeded histories hold cross-owner removes: a remove that names one element
 * and lists the dots another element holds, in a patch other than the one
 * that added them. The in-memory reducer deletes the element that holds the
 * dot (`ORSet` and `full-v7` tombstone by dot). Every session path must give
 * the same membership in every order, with causal and skewed clocks: the
 * session replay (read before and after close, and by point reads on the
 * retained roots), the liveness-only replay, the join of two sessions, the
 * replay diff of both reducers, and the bridge from a decoded base state. A Git host must
 * agree on `materialize()` and `hasNode`.
 *
 * A third corpus also reuses dots: stored history can hold one dot on more
 * than one element (#1022). A remove of one of them then lists a dot that
 * another element holds too, and ends every element that has no other dot.
 *
 * Oracle: the generator's own by-dot truth (`Truth`), which does not use a
 * reducer. Receipts are not compared: the in-memory reducer reports
 * `applied` for a cross-owner remove and the session reports `redundant` (a
 * documented difference, #1124). No clock and no ambient randomness: each
 * history comes from a fixed seed. Replay one failing seed with
 * `vitest run <file> -t "seed <n>"`.
 */

import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import StateSession from '../../../../src/domain/orset/session/StateSession.ts';
import type StateSessionCloseResult from '../../../../src/domain/orset/session/StateSessionCloseResult.ts';
import TrieCursor from '../../../../src/domain/orset/trie/TrieCursor.ts';
import TrieGeometry from '../../../../src/domain/orset/trie/TrieGeometry.ts';
import {
  materializationSessionOpen,
  reduceSessionBackedState,
  type MaterializeSessionOpen,
} from '../../../../src/domain/services/controllers/MaterializeSessionBridge.ts';
import { encodeEdgeKey, reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { projectState } from '../../../../src/domain/services/state/StateSerializer.ts';
import {
  ReducerSessionFrame,
  applyLivenessInSession,
  joinFrames,
  reducePatchesInSession,
} from '../../../../src/domain/services/JoinReducerSession.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import type { PatchDiff } from '../../../../src/domain/types/PatchDiff.ts';
import { decodeWarpFullState, encodeWarpFullState } from '../../../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import cborCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type MaterializationWorkspacePort from '../../../../src/ports/MaterializationWorkspacePort.ts';
import { tailLiveness, tailRead, type HarnessPatch } from '../../../helpers/CheckpointTailLifecycleHarness.ts';
import InMemoryMaterializationStore, { InMemoryMaterializationWorkspace } from '../../../helpers/InMemoryMaterializationStore.ts';
import { createRng } from '../../../helpers/seededRng.ts';
import { InMemoryTrieStore } from '../../../helpers/trieHelpers.ts';
import {
  appendJournalOnly,
  appendJournalPatch,
  inGitRepo,
  withGitStorageHost,
  type GitStorageHost,
} from '../../../helpers/GitStorageJournalFixture.ts';

const SEEDS = Object.freeze([2, 5, 11, 23, 31, 47, 59, 71, 83, 97, 101, 113]);
const GIT_SEEDS = Object.freeze([5, 47]);
const WRITERS = Object.freeze(['abe', 'mid', 'zed']);
const NODES = Object.freeze(['n0', 'n1', 'n2', 'n3']);
const LABEL = 'rel';
const GEOMETRY = TrieGeometry.default16way();
const GIT_TIMEOUT = { timeout: 120_000 };

/** Skewed clocks and reused dots both take random clocks. */
const SHAPES = Object.freeze(['causal clocks', 'skewed clocks', 'reused dots'] as const);

/** What a release wrote: each remove names the node that holds the dots, and the history arrives in causal order. */
const ORDINARY = 'ordinary history';

type Shape = (typeof SHAPES)[number] | typeof ORDINARY;
type Rng = ReturnType<typeof createRng>;
type Entry = { readonly patch: Patch; readonly sha: string };
type Membership = { readonly nodes: string[]; readonly edges: string[] };

/** Generator truth: the live dots of each element, with removal by dot. A removed dot never comes back. */
class Truth {
  readonly nodes = new Map<string, Set<string>>();
  readonly edges = new Map<string, Set<string>>();
  readonly #removed = new Map<Map<string, Set<string>>, Set<string>>([[this.nodes, new Set()], [this.edges, new Set()]]);

  add(map: Map<string, Set<string>>, key: string, dot: string): void {
    const held = map.get(key) ?? new Set<string>();
    map.set(key, held);
    if (this.#removed.get(map)?.has(dot) !== true) { held.add(dot); }
  }

  removeDots(map: Map<string, Set<string>>, dots: readonly string[]): void {
    for (const dot of dots) { this.#removed.get(map)?.add(dot); }
    for (const held of map.values()) {
      for (const dot of dots) { held.delete(dot); }
    }
  }

  membership(): Membership {
    return { nodes: live(this.nodes), edges: live(this.edges) };
  }
}

function live(map: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  return [...map].filter(([, dots]) => dots.size > 0).map(([key]) => key).sort();
}

class Generator {
  readonly truth = new Truth();
  readonly #counters = new Map<string, number>();
  readonly #minted = new Map<string, Dot[]>();
  crossOwnerRemoves = 0;
  reusedDots = 0;

  constructor(readonly rng: Rng, readonly shape: Shape) {}

  /** A dot for an add of one family; the reuse shape sometimes repeats an earlier dot of that writer and family. */
  addDot(writer: string, family: 'node' | 'edge'): Dot {
    const minted = this.#minted.get(`${family} ${writer}`) ?? [];
    this.#minted.set(`${family} ${writer}`, minted);
    if (this.shape === 'reused dots' && minted.length > 0 && this.rng.next() < 0.7) {
      this.reusedDots += 1;
      return this.rng.pick(minted);
    }
    const dot = this.#mint(writer);
    minted.push(dot);
    return dot;
  }

  #mint(writer: string): Dot {
    const counter = (this.#counters.get(writer) ?? 0) + 1;
    this.#counters.set(writer, counter);
    return new Dot(writer, counter);
  }

  op(writer: string): PatchOp {
    return this.rng.next() < 0.5 ? this.nodeOp(writer) : this.edgeOp(writer);
  }

  /** A property write of some node, which the remove of a node hides. */
  property(value: number): PatchOp {
    return new NodePropSet(NODES[value % NODES.length] ?? 'n0', 'k', value);
  }

  nodeOp(writer: string): PatchOp {
    const victim = this.rng.next() < 0.5 ? this.#pickLive(this.truth.nodes) : null;
    if (victim === null) {
      const node = this.rng.pick([...NODES]);
      const dot = this.addDot(writer, 'node');
      this.truth.add(this.truth.nodes, node, encodeDot(dot));
      return new NodeAdd(node, dot);
    }
    const dots = [...(this.truth.nodes.get(victim) ?? [])];
    const owner = this.#namedOwner(victim, [...NODES]);
    this.truth.removeDots(this.truth.nodes, dots);
    return new NodeRemove(owner, dots);
  }

  edgeOp(writer: string): PatchOp {
    const victim = this.rng.next() < 0.5 ? this.#pickLive(this.truth.edges) : null;
    if (victim === null) {
      const from = this.rng.pick([...NODES]);
      const to = this.rng.pick([...NODES]);
      const dot = this.addDot(writer, 'edge');
      this.truth.add(this.truth.edges, encodeEdgeKey(from, to, LABEL), encodeDot(dot));
      return new EdgeAdd({ from, to, label: LABEL, dot });
    }
    const dots = [...(this.truth.edges.get(victim) ?? [])];
    const keys = NODES.map((node) => encodeEdgeKey(node, node, LABEL));
    const owner = this.#namedOwner(victim, keys);
    this.truth.removeDots(this.truth.edges, dots);
    const [from = '', to = ''] = owner.split('\0');
    return new EdgeRemove({ from, to, label: LABEL, observedDots: dots });
  }

  /** More than half of the removes name an element other than the one that holds the dots. */
  #namedOwner(holder: string, candidates: readonly string[]): string {
    const others = candidates.filter((candidate) => candidate !== holder);
    if (this.shape !== ORDINARY && others.length > 0 && this.rng.next() < 0.6) {
      this.crossOwnerRemoves += 1;
      return this.rng.pick(others);
    }
    return holder;
  }

  #pickLive(map: ReadonlyMap<string, ReadonlySet<string>>): string | null {
    const keys = live(map);
    return keys.length === 0 ? null : this.rng.pick(keys);
  }
}

type History = { readonly entries: Entry[]; readonly truth: Truth; readonly crossOwnerRemoves: number; readonly reusedDots: number };

function generate(seed: number, shape: Shape): History {
  const rng = createRng(seed);
  const generator = new Generator(rng, shape);
  const entries: Entry[] = [];
  const patchCount = rng.nextInt(10, 18);
  for (let i = 0; i < patchCount; i += 1) {
    const writer = rng.pick([...WRITERS]);
    const lamport = shape === 'causal clocks' || shape === ORDINARY ? i + 1 : rng.nextInt(1, 6);
    const sha = (i + 1).toString(16).padStart(40, '0');
    entries.push({ patch: new Patch({ writer, lamport, context: {}, ops: [generator.op(writer), generator.property(i)] }), sha });
  }
  return { entries, truth: generator.truth, crossOwnerRemoves: generator.crossOwnerRemoves, reusedDots: generator.reusedDots };
}

function orders(rng: Rng, entries: readonly Entry[]): Entry[][] {
  const byWriter = [...entries].sort((a, b) => a.patch.writer.localeCompare(b.patch.writer));
  return [[...entries], byWriter, [...entries].reverse(), rng.shuffle([...entries]), rng.shuffle([...entries])];
}

function stateMembership(state: WarpState): Membership {
  return { nodes: [...state.nodeAlive.elements()].sort(), edges: [...state.edgeAlive.elements()].sort() };
}

async function collect(source: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const item of source) { out.push(item); }
  return out.sort();
}

function openSession(store: InMemoryTrieStore, roots?: MaterializeSessionOpen, workspace?: InMemoryMaterializationWorkspace): Promise<StateSession> {
  return StateSession.open({
    nodeAliveRootOid: roots?.nodeAliveRootOid ?? null,
    edgeAliveRootOid: roots?.edgeAliveRootOid ?? null,
    store, codec: cborCodec, geometry: GEOMETRY,
    // Two dirty pages: a settle then checkpoints after almost every leaf that it changes (#1655).
    ...(workspace === undefined ? {} : { workspace, maxDirtyPages: 2 }),
  });
}

/**
 * What point reads such as `hasNode` see, and what a reader older than
 * #1120 sees: a plain trie cursor on the retained root, probed per element.
 */
async function pointReads(store: InMemoryTrieStore, rootOid: string | null, elements: readonly string[]): Promise<string[]> {
  const cursor = new TrieCursor({ rootOid, store, geometry: GEOMETRY, codec: cborCodec });
  const seen: string[] = [];
  for (const element of elements) {
    if (await cursor.contains(element)) { seen.push(element); }
  }
  return seen.sort();
}

const EDGE_KEYS = Object.freeze(NODES.flatMap((from) => NODES.map((to) => encodeEdgeKey(from, to, LABEL))));

async function pointMembership(store: InMemoryTrieStore, roots: MaterializeSessionOpen): Promise<Membership> {
  return {
    nodes: await pointReads(store, roots.nodeAliveRootOid, NODES),
    edges: await pointReads(store, roots.edgeAliveRootOid, EDGE_KEYS),
  };
}

async function sessionReplay(order: readonly Entry[], workspace?: InMemoryMaterializationWorkspace): Promise<{ readonly beforeClose: Membership; readonly points: Membership; readonly roots: StateSessionCloseResult }> {
  const store = new InMemoryTrieStore();
  const session = await openSession(store, undefined, workspace);
  const frame = new ReducerSessionFrame({
    session, prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map(),
  });
  await reducePatchesInSession(order, frame, { receipts: true });
  const beforeClose = { nodes: await collect(session.scanNodes()), edges: await collect(session.scanEdges()) };
  const roots = await session.close();
  return { beforeClose, points: await pointMembership(store, roots), roots };
}

/** Two sessions each replay one half of the order, and the second joins into the first. */
async function joinedSessions(order: readonly Entry[]): Promise<Membership> {
  const half = Math.floor(order.length / 2);
  const replayed: ReducerSessionFrame[] = [];
  for (const part of [order.slice(0, half), order.slice(half)]) {
    replayed.push(await reducePatchesInSession(part, new ReducerSessionFrame({
      session: await openSession(new InMemoryTrieStore()),
      prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map(),
    })));
  }
  const [left, right] = replayed;
  if (left === undefined || right === undefined) { throw new Error('the join needs two frames'); }
  const { session } = await joinFrames(left, right);
  return { nodes: await collect(session.scanNodes()), edges: await collect(session.scanEdges()) };
}

/** The membership an index has when it held `base` and then applies the diff of the replay. */
function afterDiff(base: Membership, diff: PatchDiff): Membership {
  const edgeKeys = (edges: PatchDiff['edgesAdded']): string[] => edges.map(({ from, to, label }) => encodeEdgeKey(from, to, label));
  const apply = (held: readonly string[], added: readonly string[], removed: readonly string[]): string[] =>
    [...new Set([...held, ...added])].filter((element) => !removed.includes(element)).sort();
  return {
    nodes: apply(base.nodes, diff.nodesAdded, diff.nodesRemoved),
    edges: apply(base.edges, edgeKeys(diff.edgesAdded), edgeKeys(diff.edgesRemoved)),
  };
}

async function livenessReplay(order: readonly Entry[]): Promise<{ readonly beforeClose: Membership; readonly points: Membership }> {
  const store = new InMemoryTrieStore();
  const session = await openSession(store);
  for (const { patch, sha } of order) {
    await applyLivenessInSession(session, patch, { sha });
  }
  const beforeClose = { nodes: await collect(session.scanNodes()), edges: await collect(session.scanEdges()) };
  const prepared = await session.prepareClose();
  return { beforeClose, points: await pointMembership(store, prepared.roots) };
}

async function bridgeReduce(
  store: InMemoryTrieStore,
  base: WarpState,
  patches: readonly Entry[],
  roots?: MaterializeSessionOpen,
): Promise<{ readonly state: WarpState; readonly roots: MaterializeSessionOpen; readonly diff: PatchDiff }> {
  const reduced = await reduceSessionBackedState({
    openStateSession: async (open, options: { readonly workspace: MaterializationWorkspacePort }) =>
      await StateSession.open({ ...open, store, codec: cborCodec, geometry: GEOMETRY, workspace: options.workspace }),
    materializations: new InMemoryMaterializationStore(),
    coordinate: new MaterializationCoordinate({ frontier: new Map([['abe', 'f'.repeat(40)]]), ceiling: null }),
    patches: patches.map((entry) => new PatchEntry(entry)),
    baseState: base,
    ...(roots === undefined ? {} : { roots }),
    receipts: false,
    wantDiff: true,
  });
  const reopen = materializationSessionOpen(reduced.roots);
  if (reopen === null || reduced.diff === undefined) { throw new Error('the session left no reopenable roots or no diff'); }
  return { state: reduced.state, roots: reopen, diff: reduced.diff };
}

/** The membership a `full-v7` reader decodes from the checkpoint bytes of a state. */
function fullV7Membership(state: WarpState): { readonly version: string; readonly membership: Membership } {
  const bytes = encodeWarpFullState(state, cborCodec);
  return {
    version: cborCodec.decode<{ version: string }>(bytes).version,
    membership: stateMembership(decodeWarpFullState(bytes, cborCodec)),
  };
}

describe('cross-owner removes delete the element that holds the dot (#1120)', () => {
  it('the corpus holds cross-owner removes and reused dots', () => {
    const histories = SHAPES.flatMap((shape) => SEEDS.map((seed) => generate(seed, shape)));
    expect(histories.reduce((total, history) => total + history.crossOwnerRemoves, 0)).toBeGreaterThanOrEqual(60);
    expect(histories.reduce((total, history) => total + history.reusedDots, 0)).toBeGreaterThanOrEqual(30);
  });

  for (const shape of SHAPES) {
    for (const seed of SEEDS) {
      it(`seed ${String(seed)} with ${shape}: every session path matches the by-dot spec`, async () => {
        const { entries, truth } = generate(seed, shape);
        const spec = truth.membership();
        const visible = projectState(reducePatches(entries));
        for (const [index, order] of orders(createRng(seed ^ 0x5eed), entries).entries()) {
          const label = `seed ${String(seed)} order ${String(index)}`;
          expect(stateMembership(reducePatches(order)), `${label} in-memory`).toEqual(spec);
          const { diff } = reducePatches(order, undefined, { trackDiff: true });
          expect(afterDiff({ nodes: [], edges: [] }, diff), `${label} in-memory diff`).toEqual(spec);
          const replayed = await sessionReplay(order);
          expect(replayed, `${label} session replay`).toMatchObject({ beforeClose: spec, points: spec });
          const bounded = await sessionReplay(order, new InMemoryMaterializationWorkspace(() => Promise.reject(new Error('this test does not promote'))));
          expect(bounded, `${label} session replay with two dirty pages`).toEqual(replayed);
          expect(await livenessReplay(order), `${label} liveness replay`).toEqual({ beforeClose: spec, points: spec });

          expect(await joinedSessions(order), `${label} joined sessions`).toEqual(spec);

          // A session seeded from the in-memory state of the first half, then one resumed on its roots.
          const half = Math.floor(order.length / 2);
          const quarter = Math.floor(half / 2);
          const store = new InMemoryTrieStore();
          const base = reducePatches(order.slice(0, quarter));
          const seeded = await bridgeReduce(store, base, order.slice(quarter, half));
          const resumed = await bridgeReduce(store, seeded.state, order.slice(half), seeded.roots);
          expect(
            { state: stateMembership(resumed.state), points: await pointMembership(store, resumed.roots) },
            `${label} bridge`,
          ).toEqual({ state: spec, points: spec });
          expect(projectState(resumed.state), `${label} visible graph`).toEqual(visible);
          expect(
            afterDiff(afterDiff(stateMembership(base), seeded.diff), resumed.diff),
            `${label} diff`,
          ).toEqual(spec);
          expect(fullV7Membership(resumed.state), `${label} full-v7 reader`).toEqual({ version: 'full-v7', membership: spec });
        }
      });
    }
  }
});

type TailTally = { answered: number; refused: number };

function harnessPatches(entries: readonly Entry[]): readonly HarnessPatch[] {
  return entries.map(({ patch, sha }) => ({ writer: patch.writer, lamport: patch.lamport, sha, ops: patch.ops }));
}

/** Reads every node through a checkpoint of `state` and a tail; an answer must be the spec's. */
async function tailReads(order: readonly Entry[], cut: number, state: WarpState, label: string): Promise<TailTally> {
  const tally = { answered: 0, refused: 0 };
  const full = projectState(reducePatches(order));
  const scenario = { checkpoint: harnessPatches(order.slice(0, cut)), tail: harnessPatches(order.slice(cut)) };
  for (const node of NODES) {
    const options = { node, checkpointState: state };
    const value = full.props.find((row) => row.node === node && row.key === 'k')?.value ?? null;
    const reads = [
      { read: await tailLiveness(scenario, options), spec: { kind: 'liveness', alive: full.nodes.includes(node) } },
      { read: await tailRead(scenario, options), spec: { kind: 'value', value } },
    ];
    for (const { read, spec } of reads) {
      if (read.kind === 'refused') {
        tally.refused += 1;
      } else {
        expect(read, `${label} ${node}`).toEqual(spec);
        tally.answered += 1;
      }
    }
  }
  return tally;
}

describe('a bounded checkpoint-tail read answers by dot or refuses (#1648)', () => {
  for (const shape of SHAPES) {
    it(`${shape}: every order, cut at three places, over both checkpoint states`, async () => {
      const total = { answered: 0, refused: 0 };
      for (const seed of SEEDS) {
        const { entries } = generate(seed, shape);
        for (const [index, order] of orders(createRng(seed ^ 0x5eed), entries).entries()) {
          for (const cut of [1, Math.floor(order.length / 2), order.length - 2]) {
            const prefix = order.slice(0, cut);
            const session = await bridgeReduce(new InMemoryTrieStore(), reducePatches([]), prefix);
            for (const [kind, state] of [['in-memory', reducePatches(prefix)], ['session', session.state]] as const) {
              const tally = await tailReads(order, cut, state, `seed ${String(seed)} order ${String(index)} cut ${String(cut)} ${kind}`);
              total.answered += tally.answered;
              total.refused += tally.refused;
            }
          }
        }
      }
      expect(total.answered).toBeGreaterThan(total.refused);
    });
  }

  it('ordinary history refuses only when the tail removes the node that is read', async () => {
    const nodes = { untouched: 0, removed: 0, refused: 0 };
    for (const seed of SEEDS) {
      const { entries } = generate(seed, ORDINARY);
      for (let cut = 1; cut < entries.length; cut += 1) {
        const checkpointState = reducePatches(entries.slice(0, cut));
        const scenario = { checkpoint: harnessPatches(entries.slice(0, cut)), tail: harnessPatches(entries.slice(cut)) };
        const full = projectState(reducePatches(entries));
        const removed = new Set(entries.slice(cut).flatMap(({ patch }) => patch.ops)
          .flatMap((op) => op instanceof NodeRemove ? [op.node] : []));
        for (const node of NODES) {
          const read = await tailLiveness(scenario, { node, checkpointState });
          nodes[removed.has(node) ? 'removed' : 'untouched'] += 1;
          if (read.kind === 'refused') {
            expect(removed.has(node), `seed ${String(seed)} cut ${String(cut)} ${node}`).toBe(true);
            nodes.refused += 1;
          } else {
            expect(read.alive, `seed ${String(seed)} cut ${String(cut)} ${node}`).toBe(full.nodes.includes(node));
          }
        }
      }
    }
    expect(nodes.untouched).toBeGreaterThan(nodes.removed);
    expect(nodes.refused).toBeGreaterThan(0);
  });
});

describe('a Git host agrees on materialize and hasNode for a cross-owner remove (#1120)', () => {
  type Seen = { readonly hasNodeBefore: string[]; readonly materialized: Membership; readonly hasNodeAfter: string[] };

  async function hasNodes(host: GitStorageHost): Promise<string[]> {
    const seen: string[] = [];
    for (const node of NODES) {
      if (await host.hasNode(node)) { seen.push(node); }
    }
    return seen;
  }

  /** `hasNode` before the host materializes (a bounded replay), the materialized state, and `hasNode` after it. */
  async function observe(cwd: string): Promise<Seen> {
    return await withGitStorageHost(cwd, 'reader', async (host) => {
      const hasNodeBefore = await hasNodes(host);
      await host.materialize();
      const state = host._cachedState;
      if (state === null) { throw new Error('the host has no cached state'); }
      return { hasNodeBefore, materialized: stateMembership(state), hasNodeAfter: await hasNodes(host) };
    });
  }

  function everywhere(spec: Membership): Seen {
    return { hasNodeBefore: spec.nodes, materialized: spec, hasNodeAfter: spec.nodes };
  }

  async function appendInOrder(cwd: string, patches: readonly Entry[]): Promise<void> {
    const tips = new Map<string, string>();
    for (const { patch } of patches) {
      tips.set(patch.writer, await appendJournalPatch(cwd, patch, tips.get(patch.writer) ?? null));
    }
  }

  for (const seed of GIT_SEEDS) {
    it(`seed ${String(seed)}: a shuffled history with skewed clocks`, GIT_TIMEOUT, async () => {
      const { entries, truth } = generate(seed, 'skewed clocks');
      const order = orders(createRng(seed ^ 0x5eed), entries)[3] ?? entries;

      const seen = await inGitRepo(`cross-owner-${String(seed)}`, async (cwd) => {
        await appendJournalOnly(cwd, order.map((entry) => entry.patch));
        return await observe(cwd);
      });

      expect(seen).toEqual(everywhere(truth.membership()));
    });

    it(`seed ${String(seed)}: writer chains appended in causal order`, GIT_TIMEOUT, async () => {
      const { entries, truth } = generate(seed, 'causal clocks');

      const seen = await inGitRepo(`cross-owner-chain-${String(seed)}`, async (cwd) => {
        await withGitStorageHost(cwd, 'init', async () => { /* writes the substrate marker */ });
        await appendInOrder(cwd, entries);
        return await observe(cwd);
      });

      expect(seen).toEqual(everywhere(truth.membership()));
    });
  }

  it('a stored history that holds one dot on two nodes, and a remove of one of them', GIT_TIMEOUT, async () => {
    const shared = new Dot('abe', 1);
    const patch = (lamport: number, op: PatchOp): Patch => new Patch({ writer: 'abe', lamport, context: {}, ops: [op] });

    const seen = await inGitRepo('cross-owner-shared-dot', async (cwd) => {
      await appendJournalOnly(cwd, [
        patch(1, new NodeAdd('n1', shared)),
        patch(2, new NodeAdd('n2', shared)),
        patch(3, new NodeAdd('n3', new Dot('abe', 2))),
        patch(4, new NodeRemove('n1', [encodeDot(shared)])),
      ]);
      return await observe(cwd);
    });

    expect(seen).toEqual(everywhere({ nodes: ['n3'], edges: [] }));
  });

  // The placements of a cross-patch cross-owner remove. `first` adds n1 and
  // n2; `last` names n1 and lists the dot that n2 holds. A replay streams
  // writer chains in writer-id order, so the writer ids set the order.
  function adds(writer: string): Patch {
    return new Patch({
      writer, lamport: 1, context: {},
      ops: [new NodeAdd('n1', new Dot(writer, 1)), new NodeAdd('n2', new Dot(writer, 2))],
    });
  }

  function removesN1ByDotOfN2(writer: string, adder: string): Patch {
    return new Patch({
      writer, lamport: 2, context: { [adder]: 2 },
      ops: [new NodeRemove('n1', [encodeDot(new Dot(adder, 2))])],
    });
  }

  const HOLDER_REMOVED: Membership = { nodes: ['n1'], edges: [] };

  it('placement: the replay applies the remove before the add', GIT_TIMEOUT, async () => {
    const seen = await inGitRepo('cross-owner-remove-first', async (cwd) => {
      await appendJournalOnly(cwd, [removesN1ByDotOfN2('abe', 'zed'), adds('zed')]);
      return await observe(cwd);
    });

    expect(seen).toEqual(everywhere(HOLDER_REMOVED));
  });

  it('placement: the replay applies the add before the remove, and a checkpoint then holds both', GIT_TIMEOUT, async () => {
    const seen = await inGitRepo('cross-owner-add-first', async (cwd) => {
      await appendJournalOnly(cwd, [adds('abe'), removesN1ByDotOfN2('zed', 'abe')]);
      const replayed = await observe(cwd);
      await withGitStorageHost(cwd, 'reader', async (host) => { await host.materialize(); await host.createCheckpoint(); });
      return { replayed, fromCheckpoint: await observe(cwd) };
    });

    expect(seen).toEqual({ replayed: everywhere(HOLDER_REMOVED), fromCheckpoint: everywhere(HOLDER_REMOVED) });
  });

  it('placement: a checkpoint holds the remove, and the add arrives as tail', GIT_TIMEOUT, async () => {
    const seen = await inGitRepo('cross-owner-tail-add', async (cwd) => {
      await appendJournalOnly(cwd, [removesN1ByDotOfN2('abe', 'zed')]);
      await withGitStorageHost(cwd, 'reader', async (host) => { await host.materialize(); await host.createCheckpoint(); });
      await appendJournalPatch(cwd, adds('zed'));
      return await observe(cwd);
    });

    expect(seen).toEqual(everywhere(HOLDER_REMOVED));
  });
});
