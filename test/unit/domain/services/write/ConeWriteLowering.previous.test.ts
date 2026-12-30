/** #1334: a lowered property write records the events of the versions its captured basis holds. */
import { describe, expect, it } from 'vitest';
import { intent } from '../../../../../advanced.ts';
import IntentSequence from '../../../../../src/domain/api/IntentSequence.ts';
import WarpWriteGrant from '../../../../../src/domain/api/WarpWriteGrant.ts';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import DotMint from '../../../../../src/domain/crdt/DotMint.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../../../src/domain/crdt/VersionVector.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import { CONE_CONCURRENT_SET_CAP } from '../../../../../src/domain/services/cone/ConeConcurrentSet.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeWriteBasis from '../../../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWritePremise from '../../../../../src/domain/services/cone/ConeWritePremise.ts';
import ConeWriteTargets from '../../../../../src/domain/services/cone/ConeWriteTargets.ts';
import ContentStagingAuthority from '../../../../../src/domain/services/ContentStagingAuthority.ts';
import { PatchBuilder } from '../../../../../src/domain/services/PatchBuilder.ts';
import ConeWriteLowering from '../../../../../src/domain/services/write/ConeWriteLowering.ts';
import LoweredConeWrite from '../../../../../src/domain/services/write/LoweredConeWrite.ts';
import WriterFrontierLimit from '../../../../../src/domain/services/write/WriterFrontierLimit.ts';
import { WARP_WRITER_LIMIT } from '../../../../../src/application/WarpWriteComposition.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { createPatchBuilderMockPersistence, RecordingPatchJournal } from '../PatchBuilderTestHarness.ts';

const GRAPH = 'g';
const GRANT = new WarpWriteGrant({ authority: 'a', budget: { records: 9, bytes: 9999, work: 9 } });
const EDGE = { from: 'a', to: 'b', label: 'rel' };
const REGISTERS_OF_X = new ConeWriteTargets({ nodes: [], edges: [], registerNodes: ['x'] });

/** The event of operation `opIndex` of a fed patch. */
function eventOf(entry: PatchEntry, opIndex: number): EventId {
  return new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, opIndex);
}

function laneOf(feed: MemoryConeFeed): ConeLaneBasis {
  return ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: GRAPH });
}

async function basisOf(feed: MemoryConeFeed, targets: ConeWriteTargets): Promise<ConeWriteBasis> {
  const cone = laneOf(feed);
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
  return await ConeWriteBasis.capture({ reader: cone.reader, basis, targets, policy: 'warn' });
}

function builderOf(writer: string): PatchBuilder {
  const refs = createPatchBuilderMockPersistence();
  return new PatchBuilder({
    persistence: refs, graphName: GRAPH, writerId: writer, lamport: 1, patchJournal: new RecordingPatchJournal(refs),
    versionVector: VersionVector.empty(), dotMint: DotMint.after(writer, 0), getCurrentState: () => null,
  });
}

/** The node property sets `writer` lowers for `x.key = 'new'` from the lane as `feed` holds it. */
async function lowered(feed: MemoryConeFeed, key: string, writer = 'alice'): Promise<readonly NodePropSet[]> {
  const builder = builderOf(writer);
  const lowering = new ConeWriteLowering({
    graph: GRAPH, cone: laneOf(feed),
    content: new ContentStagingAuthority(), crypto: new NodeCryptoAdapter(), writers: new WriterFrontierLimit(WARP_WRITER_LIMIT),
    openPatch: async () => await Promise.resolve(builder), transientHostFailure: () => false,
  });
  const result = await lowering.lower({
    writer, grant: GRANT, sequence: IntentSequence.from(intent.property.set({ subject: 'x', key, value: 'new' })),
  });
  expect(result).toBeInstanceOf(LoweredConeWrite);
  return builder.ops.filter((op): op is NodePropSet => op instanceof NodePropSet);
}

/** A builder of `alice` that captured `targets` from the lane, and records `observed` heads (all of them by default). */
async function captured(feed: MemoryConeFeed, targets: ConeWriteTargets, observed?: ConeBasis): Promise<PatchBuilder> {
  const builder = builderOf('alice');
  const premise = await laneOf(feed).writePremise();
  if (!(premise instanceof ConeWritePremise)) { throw new Error('expected a premise'); }
  await builder.prepareConeWriteBasis(targets, premise, observed ?? premise.from);
  return builder;
}

/** A feed where `w1` added `x` and set `x.k = 0`. */
function seeded(): { readonly feed: MemoryConeFeed; readonly first: PatchEntry } {
  const feed = new MemoryConeFeed(GRAPH);
  const first = feed.append('w1', [new NodeAdd('x', new Dot('w1', 1)), new NodePropSet({ node: 'x', key: 'k', value: 0, previous: [] })]);
  return { feed, first };
}

describe('ConeWriteBasis property previous events', () => {
  it('names the winner of a register the basis holds', async () => {
    const { feed } = seeded();
    const second = feed.append('w1', [new NodePropSet('x', 'k', 1)]);
    const basis = await basisOf(feed, REGISTERS_OF_X);
    expect(basis.nodePropertyPrevious('x', 'k')).toEqual([eventOf(second, 0)]);
  });

  it('names no previous event for a first write, and none for a key the basis does not capture', async () => {
    const { feed } = seeded();
    const basis = await basisOf(feed, REGISTERS_OF_X);
    expect(basis.nodePropertyPrevious('x', 'fresh')).toEqual([]);
    expect(basis.nodePropertyPrevious('uncaptured', 'k')).toBeUndefined();
  });

  it('names both concurrent versions when the basis holds two', async () => {
    const { feed, first } = seeded();
    const rival = feed.append('w2', [new NodePropSet('x', 'k', 9)]);
    const basis = await basisOf(feed, REGISTERS_OF_X);
    const named = basis.nodePropertyPrevious('x', 'k') ?? [];
    expect(named).toHaveLength(2);
    expect(named).toEqual(expect.arrayContaining([eventOf(first, 1), eventOf(rival, 0)]));
  });

  it('names every concurrent version of a register, also those whose values the record evicted', async () => {
    const { feed, first } = seeded();
    const rivals = Array.from({ length: CONE_CONCURRENT_SET_CAP + 2 }, (_, index) => feed.append(`w${String(index + 2)}`, [new NodePropSet('x', 'k', index)]));
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    expect((await cone.reader.node(basis.root, 'x')).concurrency.register('k').overflow).toBeGreaterThan(0);
    const named = (await basisOf(feed, REGISTERS_OF_X)).nodePropertyPrevious('x', 'k') ?? [];
    expect(named).toHaveLength(rivals.length + 1);
    expect(named).toEqual(expect.arrayContaining([eventOf(first, 1), ...rivals.map((rival) => eventOf(rival, 0))]));
  });

  it('names the winner of an edge register the basis captured', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    const written = feed.append('w1', [
      new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ ...EDGE, dot: new Dot('w1', 3) }),
      new EdgePropSet({ ...EDGE, key: 'w', value: 1 }),
    ]);
    const basis = await basisOf(feed, new ConeWriteTargets({ nodes: [], edges: [EDGE] }));
    expect(basis.edgePropertyPrevious({ ...EDGE, key: 'w' })).toEqual([eventOf(written, 3)]);
    expect(basis.edgePropertyPrevious({ ...EDGE, key: 'other' })).toEqual([]);
    expect(basis.edgePropertyPrevious({ from: 'b', to: 'a', label: 'rel', key: 'w' })).toBeUndefined();
  });
});

describe('ConeFold property previous events', () => {
  it('keeps the link on the record, so the record of x = 1 names the event of x = 0', async () => {
    const { feed, first } = seeded();
    const before = await basisOf(feed, REGISTERS_OF_X);
    const second = feed.append('w1', [new NodePropSet({ node: 'x', key: 'k', value: 1, previous: before.nodePropertyPrevious('x', 'k') })]);
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    const register = (await cone.reader.node(basis.root, 'x')).props.get('k');
    expect(register).toMatchObject({ value: 1, eventId: eventOf(second, 0) });
    expect(register?.previous).toEqual([eventOf(first, 1)]);
    const [third] = await lowered(feed, 'k');
    expect(third?.previous).toEqual([eventOf(second, 0)]);
  });

  it('keeps a register written without the link as missing, not as a first write', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    feed.append('w1', [new NodeAdd('x', new Dot('w1', 1)), new NodePropSet('x', 'k', 0)]);
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    const register = (await cone.reader.node(basis.root, 'x')).props.get('k');
    expect(register).toMatchObject({ value: 0 });
    expect(register?.previous).toBeUndefined();
  });
});

describe('ConeWriteLowering property previous events', () => {
  it('lowers a property set that names the version the writer saw', async () => {
    const { feed, first } = seeded();
    const [op] = await lowered(feed, 'k');
    expect(op?.previous).toEqual([eventOf(first, 1)]);
  });

  it('lowers a first write with an empty link, not a missing one', async () => {
    const { feed } = seeded();
    const [op] = await lowered(feed, 'fresh');
    expect(op).toBeDefined();
    expect(op?.previous).toEqual([]);
  });

  it('lowers two concurrent writes from one basis that both name the same previous event', async () => {
    const { feed, first } = seeded();
    const [fromAlice] = await lowered(feed, 'k', 'alice');
    const [fromBob] = await lowered(feed, 'k', 'bob');
    expect(fromAlice?.previous).toEqual([eventOf(first, 1)]);
    expect(fromBob?.previous).toEqual(fromAlice?.previous);
  });

  it('names both versions of a plural basis, and the links alone rebuild the plurality', async () => {
    const { feed, first } = seeded();
    const rival = feed.append('w2', [new NodePropSet('x', 'k', 9)]);
    const [op] = await lowered(feed, 'k');
    expect(op?.previous).toHaveLength(2);
    expect(op?.previous).toEqual(expect.arrayContaining([eventOf(first, 1), eventOf(rival, 0)]));
    const rebuilt: unknown[] = [];
    for (const event of op?.previous ?? []) {
      const entry = await feed.patchAt(GRAPH, event);
      expect(entry).toBeInstanceOf(PatchEntry);
      rebuilt.push(entry instanceof PatchEntry ? entry.patch.ops[event.opIndex] : null);
    }
    expect(rebuilt.map((source) => (source instanceof NodePropSet ? source.value : null)).sort()).toEqual([0, 9]);
  });

  it('names the register the record still holds when the node was removed', async () => {
    const { feed, first } = seeded();
    feed.append('w1', [new NodeRemove('x', ['w1:1'])]);
    const [op] = await lowered(feed, 'k');
    expect(op?.previous).toEqual([eventOf(first, 1)]);
  });

  it('writes the link into the wire operation of the built patch', async () => {
    const { feed, first } = seeded();
    const builder = await captured(feed, REGISTERS_OF_X);
    builder.setProperty('x', 'k', 'new').setProperty('y', 'k', 'new');
    const [inTargets, uncaptured] = builder.build().ops;
    expect(inTargets).toMatchObject({ type: 'PropSet', node: 'x', previous: [eventOf(first, 1)] });
    expect(uncaptured).toMatchObject({ type: 'PropSet', node: 'y' });
    expect(uncaptured).not.toHaveProperty('previous');
  });

  it('lowers an edge property set that names the version its captured edge record holds', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    const written = feed.append('w1', [
      new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ ...EDGE, dot: new Dot('w1', 3) }),
      new EdgePropSet({ ...EDGE, key: 'w', value: 1, previous: [] }),
    ]);
    const builder = await captured(feed, new ConeWriteTargets({ nodes: [], edges: [EDGE] }));
    builder.setEdgeProperty('a', 'b', 'rel', 'w', 2).setEdgeProperty('a', 'b', 'rel', 'fresh', 3);
    const [replaced, fresh] = builder.ops;
    expect(replaced).toBeInstanceOf(EdgePropSet);
    expect(replaced).toMatchObject({ key: 'w', previous: [eventOf(written, 3)] });
    expect(fresh).toMatchObject({ key: 'fresh', previous: [] });
  });

  it('names a version that the write races, and still reports the race', async () => {
    const { feed, first } = seeded();
    const builder = await captured(feed, REGISTERS_OF_X, ConeBasis.empty());
    builder.setProperty('x', 'k', 'new');
    expect(builder.ops[0]).toMatchObject({ previous: [eventOf(first, 1)] });
    expect(builder.coneWriteRaces().patches).toEqual([{ writer: 'w1', coordinate: first.sha }]);
  });

  it('links the payload of an entity whose subject the write captured, and not of an allocated subject', async () => {
    const { feed, first } = seeded();
    const builder = await captured(feed, REGISTERS_OF_X);
    builder.addEntity('x', { fresh: 1, k: 2 }).addEntityAuto('note', { k: 1 });
    const [fresh, replaced, allocated] = builder.ops.filter((op) => op instanceof NodePropSet);
    expect(fresh).toMatchObject({ node: 'x', key: 'fresh', previous: [] });
    expect(replaced).toMatchObject({ node: 'x', key: 'k', previous: [eventOf(first, 1)] });
    expect(allocated).toMatchObject({ key: 'k', value: 1 });
    expect(allocated).not.toHaveProperty('previous');
  });

  it('lowers a property set without the link when the write captured no cone basis', () => {
    const builder = builderOf('alice');
    builder.addNode('x').setProperty('x', 'k', 1).addNode('y').addEdge('x', 'y', 'rel').setEdgeProperty('x', 'y', 'rel', 'w', 1);
    const sets = builder.ops.filter((op) => op instanceof NodePropSet || op instanceof EdgePropSet);
    expect(sets).toHaveLength(2);
    for (const op of sets) {
      expect(op).not.toHaveProperty('previous');
    }
  });
});
