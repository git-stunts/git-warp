/**
 * Builds a checkpoint-tail property read over real index roots and compares
 * it with the state every delivery order of the same operations reduces to.
 *
 * The checkpoint is the JoinReducer state of the checkpoint patches. Its
 * bounded basis is written by `MaterializationIndexRootPlan`, the writer
 * that checkpoints use, or, for `recordsAbsent`, by the logical index
 * builder alone, which is how an index root looks when it was written
 * without node lifecycle records. The tail is served per writer after the
 * checkpoint frontier, as `CheckpointTailWitnessScan` expects.
 */

import NodeLiveDots from '../../src/domain/artifacts/NodeLiveDots.ts';
import TombstonedDotLimits from '../../src/domain/artifacts/TombstonedDotLimits.ts';
import ContinuumEvidencePosture from '../../src/domain/continuum/ContinuumEvidencePosture.ts';
import PersistenceError from '../../src/domain/errors/PersistenceError.ts';
import QueryError from '../../src/domain/errors/QueryError.ts';
import { applyPatchOp, createEmptyState } from '../../src/domain/services/JoinReducer.ts';
import { MaterializationIndexRootPlan } from '../../src/domain/services/controllers/MaterializationIndexRoots.ts';
import LogicalIndexBuildService from '../../src/domain/services/index/LogicalIndexBuildService.ts';
import NodeLifecycleIndexBuilder from '../../src/domain/services/index/NodeLifecycleIndexBuilder.ts';
import { isHiddenEdgeShardPath } from '../../src/domain/services/index/HiddenEdgeShardReader.ts';
import {
  NODE_LIFECYCLE_RECEIPT_PATH,
  nodeLifecycleShardPath,
} from '../../src/domain/services/index/NodeLifecycleShardReader.ts';
import CheckpointTailAdmissionBinding from '../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import CheckpointTailFactReducer from '../../src/domain/services/optic/CheckpointTailFactReducer.ts';
import CheckpointTailWitnessLocator from '../../src/domain/services/optic/CheckpointTailWitnessLocator.ts';
import Optic from '../../src/domain/services/optic/Optic.ts';
import type { Direction } from '../../src/ports/NeighborProviderPort.ts';
import type NeighborhoodOpticReadResult from '../../src/domain/services/optic/NeighborhoodOpticReadResult.ts';
import type { NeighborhoodOpticEdge } from '../../src/domain/services/optic/NeighborhoodOpticReadResult.ts';
import OpticSupportRule from '../../src/domain/services/optic/OpticSupportRule.ts';
import type NodeOpticReadResult from '../../src/domain/services/optic/NodeOpticReadResult.ts';
import OpticAperturePosture from '../../src/domain/services/optic/OpticAperturePosture.ts';
import OpticBasisPosture from '../../src/domain/services/optic/OpticBasisPosture.ts';
import OpticCoordinatePosture from '../../src/domain/services/optic/OpticCoordinatePosture.ts';
import ReferenceAdmissionPolicy from '../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../src/domain/services/state/checkpointHelpers.ts';
import { projectState } from '../../src/domain/services/state/StateSerializer.ts';
import type WarpState from '../../src/domain/services/state/WarpState.ts';
import type BundleHandle from '../../src/domain/storage/BundleHandle.ts';
import WarpStream from '../../src/domain/stream/WarpStream.ts';
import Patch from '../../src/domain/types/Patch.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import type { PropValue } from '../../src/domain/types/PropValue.ts';
import { EventId } from '../../src/domain/utils/EventId.ts';
import SavedOwnedReferenceMark from '../../src/domain/services/SavedOwnedReferenceMark.ts';
import defaultCodec from '../../src/infrastructure/codecs/CborCodec.ts';
import ArtifactStagingPort from '../../src/ports/ArtifactStagingPort.ts';
import type { CheckpointBasis } from '../../src/ports/CheckpointStorePort.ts';
import type CodecPort from '../../src/ports/CodecPort.ts';
import InMemoryCheckpointStore from './InMemoryCheckpointStore.ts';
import MockIndexStorage from './MockIndexStorage.ts';

export const HARNESS_NODE = 'n';
export const HARNESS_KEY = 'k';
const CHECKPOINT_SHA = 'c'.repeat(40);
const GRAPH_NAME = 'checkpoint-tail-lifecycle';

/** One patch: its writer, lamport, sha and ops. */
export type HarnessPatch = Readonly<{
  writer: string;
  lamport: number;
  sha: string;
  ops: readonly PatchOp[];
}>;

export type HarnessScenario = Readonly<{
  checkpoint: readonly HarnessPatch[];
  tail: readonly HarnessPatch[];
}>;

export type HarnessRead =
  | Readonly<{ kind: 'value'; value: PropValue | null }>
  | Readonly<{ kind: 'refused'; reason: string }>;

export type HarnessLiveness =
  | Readonly<{ kind: 'liveness'; alive: boolean }>
  | Readonly<{ kind: 'refused'; reason: string }>;

type Step = readonly [PatchOp, EventId];

/** Every operation of the patches, with the EventId the reducer gives it. */
export function stepsOf(patches: readonly HarnessPatch[]): readonly Step[] {
  return patches.flatMap((patch) => patch.ops.map((op, opIndex): Step => [
    op,
    new EventId(patch.lamport, patch.writer, patch.sha, opIndex),
  ]));
}

export function replay(steps: readonly Step[]): WarpState {
  const state = createEmptyState();
  for (const [op, eventId] of steps) {
    applyPatchOp(state, op, eventId);
  }
  return state;
}

export function visibleValue(state: WarpState): PropValue | null {
  return projectState(state).props
    .find((row) => row.node === HARNESS_NODE && row.key === HARNESS_KEY)?.value ?? null;
}

/**
 * The visible value after every delivery order of every operation. Throws
 * when two orders disagree, which would make the oracle itself unsound.
 */
export function materializedValue(scenario: HarnessScenario): PropValue | null {
  const values = permutations(stepsOf([...scenario.checkpoint, ...scenario.tail]))
    .map((order) => visibleValue(replay(order)));
  const [first] = values;
  if (first === undefined || values.some((value) => value !== first)) {
    throw new Error(`delivery orders disagree: ${values.map(String).join(', ')}`);
  }
  return first;
}

/**
 * Damage applied to the index root after the checkpoint writer wrote it:
 * `drop-node-lifecycle-shard` removes the harness node's `life_XX` member and
 * keeps the receipt; `receipt-schema-version` replaces the receipt with one
 * whose schema version this runtime does not read. `receipt-schema-2` and
 * `receipt-schema-3` replace it with the receipt that an earlier runtime wrote,
 * which has no tombstoned dot limits. `drop-hidden-edge-shard` drops the first
 * hidden edge shard, and `receipt-without-hidden-edge-count` replaces a receipt
 * that counts none with one of the same schema that does not know its hidden edges.
 * `receipt-without-hidden-edge-limit` replaces a receipt with the older form that
 * counts the hidden edge shards and gives no limit.
 */
export type HarnessRootDamage = 'drop-node-lifecycle-shard' | 'receipt-schema-version' | 'receipt-schema-2' | 'receipt-schema-3'
  | 'drop-hidden-edge-shard' | 'receipt-without-hidden-edge-count' | 'receipt-without-hidden-edge-limit';

const DAMAGED_RECEIPT_SCHEMAS: Readonly<Partial<Record<HarnessRootDamage, number>>> = Object.freeze({
  'receipt-schema-version': 5,
  'receipt-schema-2': 2,
  'receipt-schema-3': 3,
});

/**
 * `node` is the node to read, HARNESS_NODE when absent. `checkpointState` is
 * the state that the checkpoint stores, when it is not the in-memory replay
 * of the checkpoint patches.
 */
export type HarnessReadOptions = Readonly<{
  /** The most hidden edges that a record lists; the production limit when absent. */
  hiddenEdgeLimit?: number;
  recordsAbsent?: boolean;
  damage?: HarnessRootDamage;
  node?: string;
  checkpointState?: WarpState;
}>;

/** Reads the property through CheckpointTailWitnessLocator over a written basis. */
export async function tailRead(
  scenario: HarnessScenario,
  options: HarnessReadOptions = {},
): Promise<HarnessRead> {
  const checkpoint = options.checkpointState ?? replay(stepsOf(scenario.checkpoint));
  const indexStore = new MockIndexStorage();
  const written = await writeBasis(checkpoint, indexStore, options.recordsAbsent ?? false);
  const roots = options.damage === undefined ? written : await damageRoot(written, indexStore, options.damage);
  const source = new HarnessSource({ indexStore, scenario, roots });
  const locator = new CheckpointTailWitnessLocator({ source });
  try {
    const result = await locator.readNodeProperty(propertyOptic(options.node ?? HARNESS_NODE));
    return { kind: 'value', value: result.value ?? null };
  } catch (error) {
    if (!(error instanceof QueryError)) { throw error; }
    return { kind: 'refused', reason: refusalReason(error) };
  }
}

/** Reads node membership through the production locator over checkpoint-writer roots. */
export async function tailNodeRead(
  scenario: HarnessScenario,
  options: HarnessReadOptions = {},
): Promise<NodeOpticReadResult> {
  const indexStore = new MockIndexStorage();
  const checkpoint = options.checkpointState ?? replay(stepsOf(scenario.checkpoint));
  const written = await writeBasis(checkpoint, indexStore, options.recordsAbsent ?? false);
  const roots = options.damage === undefined ? written : await damageRoot(written, indexStore, options.damage);
  const locator = new CheckpointTailWitnessLocator({ source: new HarnessSource({ indexStore, scenario, roots }) });
  return await locator.readNode(Optic.node({
    coordinatePosture: OpticCoordinatePosture.capturedCoordinate(),
    aperturePosture: OpticAperturePosture.defaultFullRead(),
    basisPosture: OpticBasisPosture.checkpointTailBasisVerified(),
    evidencePosture: ContinuumEvidencePosture.translatedGitWarpEvidence(),
    nodeId: options.node ?? HARNESS_NODE,
  }));
}

export type HarnessEdges =
  | Readonly<{ kind: 'edges'; edges: readonly string[] }>
  | Readonly<{ kind: 'refused'; reason: string }>;

export type HarnessWalk =
  | Readonly<{ kind: 'nodes'; nodes: readonly string[] }>
  | Readonly<{ kind: 'refused'; reason: string }>;

/** `direction from to label` of one edge, as `edgesOf` writes the full state. */
function edgeText(subject: string, edge: NeighborhoodOpticEdge): string {
  return [edge.direction, subject, edge.neighborId, edge.label].join(' ');
}

/** The edges of a node in the full state. */
export function edgesOf(state: WarpState, node: string, direction: Direction): readonly string[] {
  return projectState(state).edges.flatMap(({ from, to, label }) => [
    ...(direction !== 'in' && from === node ? [['out', from, to, label].join(' ')] : []),
    ...(direction !== 'out' && to === node ? [['in', to, from, label].join(' ')] : []),
  ]).sort();
}

/** Reads every page of a neighborhood, or gives the cause of the refusal. */
export async function tailNeighborhood(
  scenario: HarnessScenario,
  direction: Direction,
  options: HarnessReadOptions & Readonly<{ limit?: number }> = {},
): Promise<HarnessEdges> {
  const subject = options.node ?? HARNESS_NODE;
  const locator = await locatorOver(scenario, options);
  const optic = Optic.neighborhood({ ...POSTURE, nodeId: subject });
  const edges: string[] = [];
  let cursor: string | null = null;
  try {
    do {
      const page: NeighborhoodOpticReadResult = await locator.readNeighborhood(optic, {
        direction, limit: options.limit ?? 50, ...(cursor === null ? {} : { cursor }),
      });
      edges.push(...page.edges.map((edge) => edgeText(subject, edge)));
      cursor = page.cursor;
    } while (cursor !== null);
    return { kind: 'edges', edges: edges.sort() };
  } catch (error) {
    if (!(error instanceof QueryError)) { throw error; }
    return { kind: 'refused', reason: refusalReason(error) };
  }
}

/** The first page of a neighborhood, with its read identity. */
export async function tailNeighborhoodPage(
  scenario: HarnessScenario,
  options: HarnessReadOptions & Readonly<{ direction?: Direction }> = {},
): Promise<NeighborhoodOpticReadResult> {
  const optic = Optic.neighborhood({ ...POSTURE, nodeId: options.node ?? HARNESS_NODE });
  return await (await locatorOver(scenario, options)).readNeighborhood(optic, { direction: options.direction ?? 'both', limit: 50 });
}

/** The message of the refusal of a neighborhood read, or null when it answers. */
export async function tailNeighborhoodError(scenario: HarnessScenario, options: HarnessReadOptions = {}): Promise<string | null> {
  try {
    await tailNeighborhoodPage(scenario, options);
    return null;
  } catch (error) {
    if (!(error instanceof QueryError)) { throw error; }
    return error.message;
  }
}

/** The nodes that a breadth-first walk visits from a node, or the cause of the refusal. */
export async function tailWalk(scenario: HarnessScenario, options: HarnessReadOptions = {}): Promise<HarnessWalk> {
  const locator = await locatorOver(scenario, options);
  const optic = Optic.traversal({
    ...POSTURE, startNodeId: options.node ?? HARNESS_NODE, supportRule: OpticSupportRule.traversalWindow(),
  });
  try {
    const walk = await locator.readTraversal(optic, { direction: 'out', maxDepth: 5, maxNodes: 50, maxEdges: 50 });
    return { kind: 'nodes', nodes: walk.visitedNodeIds };
  } catch (error) {
    if (!(error instanceof QueryError)) { throw error; }
    return { kind: 'refused', reason: refusalReason(error) };
  }
}

const POSTURE = Object.freeze({
  coordinatePosture: OpticCoordinatePosture.capturedCoordinate(),
  aperturePosture: OpticAperturePosture.defaultFullRead(),
  basisPosture: OpticBasisPosture.checkpointTailBasisVerified(),
  evidencePosture: ContinuumEvidencePosture.translatedGitWarpEvidence(),
});

async function locatorOver(scenario: HarnessScenario, options: HarnessReadOptions): Promise<CheckpointTailWitnessLocator> {
  const indexStore = new MockIndexStorage();
  const checkpoint = options.checkpointState ?? replay(stepsOf(scenario.checkpoint));
  const written = await withHiddenEdgeLimit(
    await writeBasis(checkpoint, indexStore, options.recordsAbsent ?? false),
    { state: checkpoint, store: indexStore, limit: options.hiddenEdgeLimit },
  );
  const roots = options.damage === undefined ? written : await damageRoot(written, indexStore, options.damage);
  return new CheckpointTailWitnessLocator({ source: new HarnessSource({ indexStore, scenario, roots }) });
}

/** Whether the node is live, or the cause of the refusal. */
export async function tailLiveness(scenario: HarnessScenario, options: HarnessReadOptions = {}): Promise<HarnessLiveness> {
  try {
    const { alive } = await tailNodeRead(scenario, options);
    return { kind: 'liveness', alive };
  } catch (error) {
    if (!(error instanceof QueryError)) { throw error; }
    return { kind: 'refused', reason: refusalReason(error) };
  }
}

/**
 * The reducer's answer for every order of the tail patches, given what the
 * written basis carries: the checkpoint's lifecycle records, the register
 * EventId that is not stale, the visible value and the node's liveness.
 */
export function reducerReadsInEveryTailOrder(scenario: HarnessScenario): readonly HarnessRead[] {
  const checkpoint = replay(stepsOf(scenario.checkpoint));
  const register = checkpoint.getNodeProp(HARNESS_NODE, HARNESS_KEY);
  const reducer = new CheckpointTailFactReducer({ graphName: GRAPH_NAME });
  return permutations(scenario.tail).map((order) => {
    try {
      const value = reducer.reduceProperty({
        baseValue: visibleValue(checkpoint) ?? undefined,
        checkpointLifecycle: {
          kind: 'witnessed',
          lifecycle: checkpoint,
          baseRegisterEvent: register === undefined || checkpoint.isStaleNodeRegister(HARNESS_NODE, register)
            ? null
            : register.eventId,
          baseAlive: checkpoint.nodeAlive.contains(HARNESS_NODE),
          floatingTombstones: checkpointTombstonesOf(checkpoint, HARNESS_NODE),
          tombstonedDotLimits: TombstonedDotLimits.of(checkpoint.nodeAlive.tombstonesIter()),
          liveDots: NodeLiveDots.of(checkpoint.nodeAlive.getDots(HARNESS_NODE)),
        },
        tailEntries: order.map(tailEntry),
        nodeId: HARNESS_NODE,
        propertyKey: HARNESS_KEY,
      });
      return { kind: 'value', value: value ?? null };
    } catch (error) {
      if (error instanceof QueryError && typeof error.context['reason'] === 'string') {
        return { kind: 'refused', reason: error.context['reason'] };
      }
      throw error;
    }
  });
}

/**
 * The tombstones a bounded read of `nodeId` gets from the lifecycle family:
 * the receipt's tombstones that no entry holds, and the tombstoned dots of
 * the node's own entry.
 */
function checkpointTombstonesOf(state: WarpState, nodeId: string): ReadonlySet<string> {
  const held = new Set(state.nodeAlive.entryDotsIter());
  return new Set([...state.nodeAlive.tombstonesIter()]
    .filter((dot) => !held.has(dot) || state.nodeAlive.hasDot(nodeId, dot)));
}

function tailEntry(patch: HarnessPatch): CheckpointTailPatchEntry {
  return {
    sha: patch.sha,
    patch: new Patch({ schema: 3, writer: patch.writer, lamport: patch.lamport, context: {}, ops: [...patch.ops] }),
  };
}

type WrittenBasis = Readonly<{ indexRoot: BundleHandle | null; propertyRoot: BundleHandle | null }>;

async function writeBasis(
  state: WarpState,
  store: MockIndexStorage,
  recordsAbsent: boolean,
): Promise<WrittenBasis> {
  const roots = await MaterializationIndexRootPlan.create({ state, store }).write(new UnusedStaging());
  const indexRoot = recordsAbsent
    ? await store.writeShards(WarpStream.from(
      new LogicalIndexBuildService().buildLogicalIndexBuilder(state).yieldShards(),
    ))
    : roots.roaringIndexes.handle;
  return { indexRoot, propertyRoot: roots.properties.handle };
}

/** Replaces the lifecycle family of the root with one that is built under another hidden edge limit. */
async function withHiddenEdgeLimit(roots: WrittenBasis, { state, store, limit }: Readonly<{
  state: WarpState;
  store: MockIndexStorage;
  limit: number | undefined;
}>): Promise<WrittenBasis> {
  if (limit === undefined || roots.indexRoot === null) {
    return roots;
  }
  const family = await store.writeShards(WarpStream.from(NodeLifecycleIndexBuilder.fromState(state, limit).yieldShards()));
  const kept = Object.entries(await store.readShardHandles(roots.indexRoot)).filter(([path]) => !path.startsWith('life_'));
  return { ...roots, indexRoot: store.writeIndex({ ...Object.fromEntries(kept), ...await store.readShardHandles(family) }) };
}

async function damageRoot(
  roots: WrittenBasis,
  store: MockIndexStorage,
  damage: HarnessRootDamage,
): Promise<WrittenBasis> {
  if (roots.indexRoot === null) {
    throw new Error('harness damage needs an index root');
  }
  const members = await store.readShardHandles(roots.indexRoot);
  const target = damagedMember(damage, Object.keys(members));
  const handle = members[target];
  if (handle === undefined) {
    throw new Error(`harness damage expected member ${target}`);
  }
  const kept = Object.fromEntries(Object.entries(members).filter(([path]) => path !== target));
  if (damage === 'receipt-without-hidden-edge-count' || damage === 'receipt-without-hidden-edge-limit') {
    const { hiddenEdgeLimit: _limit, hiddenEdgeShardCount, ...receipt } = defaultCodec.decode<{ hiddenEdgeLimit: number; hiddenEdgeShardCount: number }>(
      await readAll(store.openShard(handle)),
    );
    kept[target] = await store.writeBlob(defaultCodec.encode(
      damage === 'receipt-without-hidden-edge-count' ? receipt : { ...receipt, hiddenEdgeShardCount },
    ));
  }
  const schemaVersion = DAMAGED_RECEIPT_SCHEMAS[damage];
  if (schemaVersion !== undefined) {
    const receipt = defaultCodec.decode<{ nodeCount: number; shardCount: number; floatingTombstones: string[] }>(
      await readAll(store.openShard(handle)),
    );
    kept[target] = await store.writeBlob(defaultCodec.encode({
      schemaVersion,
      nodeCount: receipt.nodeCount,
      shardCount: receipt.shardCount,
      floatingTombstones: receipt.floatingTombstones,
    }));
  }
  return { indexRoot: store.writeIndex(kept), propertyRoot: roots.propertyRoot };
}

function damagedMember(damage: HarnessRootDamage, paths: readonly string[]): string {
  if (damage === 'drop-node-lifecycle-shard') {
    return nodeLifecycleShardPath(HARNESS_NODE);
  }
  return (damage === 'drop-hidden-edge-shard' ? paths.find(isHiddenEdgeShardPath) : undefined) ?? NODE_LIFECYCLE_RECEIPT_PATH;
}

async function readAll(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) {
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function propertyOptic(nodeId: string): Optic {
  return Optic.nodeProperty({
    coordinatePosture: OpticCoordinatePosture.capturedCoordinate(),
    aperturePosture: OpticAperturePosture.defaultFullRead(),
    basisPosture: OpticBasisPosture.checkpointTailBasisVerified(),
    evidencePosture: ContinuumEvidencePosture.translatedGitWarpEvidence(),
    nodeId,
    propertyKey: HARNESS_KEY,
  });
}

function refusalReason(error: QueryError): string {
  const cause = error.context['cause'];
  if (typeof cause !== 'string') { throw error; }
  return cause;
}

function permutations<T>(items: readonly T[]): readonly (readonly T[])[] {
  if (items.length <= 1) {
    return [items];
  }
  return items.flatMap((item, index) => permutations([
    ...items.slice(0, index),
    ...items.slice(index + 1),
  ]).map((rest) => [item, ...rest]));
}

/** MockIndexStorage writes shards itself and never stages through this port. */
class UnusedStaging extends ArtifactStagingPort {
  override stagePage(): Promise<string> {
    return Promise.reject(new Error('harness index writes do not stage pages'));
  }

  override stageOrderedBundle(): Promise<BundleHandle> {
    return Promise.reject(new Error('harness index writes do not stage bundles'));
  }
}

class HarnessCheckpointStore extends InMemoryCheckpointStore {
  readonly #basis: CheckpointBasis;

  constructor(basis: CheckpointBasis) {
    super();
    this.#basis = basis;
  }

  override async loadBasis(): Promise<CheckpointBasis> {
    return this.#basis;
  }
}

class HarnessSource extends CheckpointTailOpticSource {
  readonly graphName = GRAPH_NAME;
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore: HarnessCheckpointStore;
  readonly _indexStore: MockIndexStorage;
  readonly #tail: readonly HarnessPatch[];

  constructor(options: Readonly<{
    indexStore: MockIndexStorage;
    scenario: HarnessScenario;
    roots: WrittenBasis;
  }>) {
    super();
    this._indexStore = options.indexStore;
    this.#tail = options.scenario.tail;
    this._checkpointStore = new HarnessCheckpointStore({
      checkpointSha: CHECKPOINT_SHA,
      stateHash: 'harness-state',
      schema: CURRENT_CHECKPOINT_SCHEMA,
      frontier: frontierOf(options.scenario.checkpoint),
      indexShardHandles: Object.freeze({}),
      indexRoot: options.roots.indexRoot,
      propertyRoot: options.roots.propertyRoot,
      ownedReferences: SavedOwnedReferenceMark.NONE,
    });
    // A source binds its admission when it is built, as a production source does (#1324).
    CheckpointTailAdmissionBinding.bind(this, ReferenceAdmissionPolicy.CURRENT);
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve([...new Set(this.#tail.map((patch) => patch.writer))]);
  }

  _readCheckpointSha(): Promise<string | null> {
    return Promise.resolve(CHECKPOINT_SHA);
  }

  _loadPatchChainFromSha(): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve([]);
  }

  _loadWriterPatches(writerId: string): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve(this.#tail.filter((patch) => patch.writer === writerId).map(tailEntry));
  }

  _validatePatchAgainstCheckpoint(
    _writerId: string,
    _incomingSha: string,
    _checkpoint: CheckpointTailCheckpointFrontier | null | undefined,
  ): Promise<void> {
    return Promise.resolve();
  }
}

function frontierOf(patches: readonly HarnessPatch[]): Map<string, string> {
  const frontier = new Map<string, string>();
  for (const patch of patches) {
    frontier.set(patch.writer, patch.sha);
  }
  return frontier;
}
