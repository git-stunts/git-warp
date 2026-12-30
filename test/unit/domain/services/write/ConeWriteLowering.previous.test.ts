/** #1334: a lowered property write records the events of the versions its captured basis holds. */
import { describe, expect, it, vi } from 'vitest';
import { intent } from '../../../../../advanced.ts';
import Intent from '../../../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../../../src/domain/api/IntentSequence.ts';
import WarpWriteGrant from '../../../../../src/domain/api/WarpWriteGrant.ts';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { LWWRegister } from '../../../../../src/domain/crdt/LWW.ts';
import DotMint from '../../../../../src/domain/crdt/DotMint.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../../../src/domain/crdt/VersionVector.ts';
import ConeOverruledClears from '../../../../../src/domain/services/cone/ConeOverruledClears.ts';
import ConePluralityReader from '../../../../../src/domain/services/cone/ConePluralityReader.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeConcurrentSet, { CONE_CONCURRENT_SET_CAP } from '../../../../../src/domain/services/cone/ConeConcurrentSet.ts';
import ConeConcurrentValue from '../../../../../src/domain/services/cone/ConeConcurrentValue.ts';
import ConeConcurrency from '../../../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeEvictedValue from '../../../../../src/domain/services/cone/ConeEvictedValue.ts';
import ConeNodeRecord from '../../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { allocateEntitySubject } from '../../../../../src/domain/services/PatchBuilderEntity.ts';
import ContentAttachmentPayload from '../../../../../src/domain/graph/ContentAttachmentPayload.ts';
import ContentAttachmentHandle from '../../../../../src/domain/graph/ContentAttachmentHandle.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../../../../src/domain/utils/previousEvents.ts';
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

  it('names the clear when the clear is the last version, and not a first write', async () => {
    const { feed } = seeded();
    const cleared = feed.append('w1', [new PropertyClear('x', 'k')]);
    expect((await basisOf(feed, REGISTERS_OF_X)).nodePropertyPrevious('x', 'k')).toEqual([eventOf(cleared, 0)]);
  });

  it('records a missing link when the register holds more versions than a link can name', async () => {
    const member = (writer: string): ConeConcurrentValue => new ConeConcurrentValue({ event: new EventId(1, writer, 'a'.repeat(40), 0), value: 1, causal: true });
    const nodeWith = (writers: number): ConeNodeRecord => {
      const versions = Array.from({ length: writers }, (_, index) => member(`w${String(index).padStart(5, '0')}`));
      const evicted = new Map(versions.slice(1).map((version) => [version.event.writerId, new ConeEvictedValue(version)]));
      const set = new ConeConcurrentSet({ members: versions.slice(0, 1), observed: new Map(), evicted });
      return new ConeNodeRecord({
        nodeId: 'x', addDots: new Set(['w1:1']), tombstones: new Set<string>(), birth: null, clear: null, props: new Map(),
        concurrency: new ConeConcurrency({ registers: new Map([['k', set]]), lifecycle: ConeConcurrentSet.empty() }),
      });
    };
    const linkOf = async (record: ConeNodeRecord): Promise<readonly EventId[] | undefined> => {
      const store = new InMemoryConeRecordStore();
      const root = await store.writeRecords(ConeRoot.empty(), [record]);
      const basis = new ConeBasis({ root, frontier: ConeBasis.empty().frontier, witness: ConeBasis.empty().witness });
      return (await ConeWriteBasis.capture({ reader: new ConeReader(store), basis, targets: REGISTERS_OF_X, policy: 'warn' })).nodePropertyPrevious('x', 'k');
    };
    expect(await linkOf(nodeWith(PREVIOUS_EVENTS_LIMIT))).toHaveLength(PREVIOUS_EVENTS_LIMIT);
    expect(await linkOf(nodeWith(PREVIOUS_EVENTS_LIMIT + 1))).toBeUndefined();
    const one = nodeWith(1);
    const passed = one.concurrency.withOverruledClears('k', new ConeOverruledClears(null));
    expect(await linkOf(one)).toHaveLength(1);
    expect(await linkOf(one.withConcurrency(passed))).toBeUndefined();
  });

  it.each(['warn', 'cascade'] as const)('names the versions of a node that the write reads to attach content (%s)', async (policy) => {
    const { feed, first } = seeded();
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    const held = await ConeWriteBasis.capture({ reader: cone.reader, basis, targets: new ConeWriteTargets({ nodes: ['x'], edges: [] }), policy });
    expect(held.nodePropertyPrevious('x', 'k')).toEqual([eventOf(first, 1)]);
    expect(held.registerOwners.size).toBe(0);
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

describe('cost of a previous-version link (#1665)', () => {
  const HELD = 50;

  /** The registers that `write` copies from a node and an edge that each hold `HELD` registers. */
  async function copiedRegisters(write: (builder: PatchBuilder) => void): Promise<number> {
    const keys = Array.from({ length: HELD }, (_, index) => `k${String(index)}`);
    const feed = new MemoryConeFeed(GRAPH);
    feed.append('w1', [
      new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ ...EDGE, dot: new Dot('w1', 3) }),
      ...keys.flatMap((key) => [new NodePropSet('a', key, 1), new EdgePropSet({ ...EDGE, key, value: 1 })]),
    ]);
    const builder = await captured(feed, new ConeWriteTargets({ nodes: [], edges: [EDGE], registerNodes: ['a'] }));
    const copies = vi.spyOn(LWWRegister.prototype, 'withValue');
    try {
      write(builder);
      return copies.mock.calls.length;
    } finally {
      copies.mockRestore();
    }
  }

  it.each([1, 20])('copies no register to link a write of %i properties of a node and an edge', async (written) => {
    const copied = await copiedRegisters((builder) => {
      for (let index = 0; index < written; index += 1) {
        const key = `k${String(index)}`;
        builder.setProperty('a', key, 2).setEdgeProperty(EDGE.from, EDGE.to, EDGE.label, key, 2);
        builder.clearProperty('a', key);
      }
      expect(builder.ops).toHaveLength(3 * written);
      expect(builder.ops.every((op) => 'previous' in op && op.previous?.length === 1)).toBe(true);
    });
    expect(copied).toBe(0);
  });
});

describe('previous events of a property clear (#1652)', () => {
  /** What a node put or patch of `x` captures: the node, and its registers. */
  const NODE_X = new ConeWriteTargets({ nodes: ['x'], edges: [], registerNodes: ['x'] });

  /** The clear that `alice` writes for `x.key` from the lane as `feed` holds it. */
  async function clearOf(feed: MemoryConeFeed, key: string): Promise<PropertyClear | undefined> {
    const builder = (await captured(feed, NODE_X)).patchNode('x', { [key]: Intent.unset() });
    return builder.ops.find((op): op is PropertyClear => op instanceof PropertyClear);
  }

  it('names the set before it, and a clear of a key that was never set is a first write', async () => {
    const { feed, first } = seeded();
    expect(await clearOf(feed, 'k')).toMatchObject({ node: 'x', key: 'k', previous: [eventOf(first, 1)] });
    expect(await clearOf(feed, 'never')).toMatchObject({ node: 'x', key: 'never', previous: [] });
  });

  it('names a clear before it, and an older clear without a link still counts as a version', async () => {
    const { feed } = seeded();
    const cleared = feed.append('w1', [new PropertyClear('x', 'k')]);
    expect((await clearOf(feed, 'k'))?.previous).toEqual([eventOf(cleared, 0)]);
  });

  it('links set, clear and set as 3 to 2 to 1 to none, and the record keeps the link of the clear', async () => {
    const { feed, first } = seeded();
    const clear = await clearOf(feed, 'k');
    if (clear === undefined) { throw new Error('expected a clear'); }
    const cleared = feed.append('w1', [clear]);
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    expect((await cone.reader.node(basis.root, 'x')).props.get('k')).toMatchObject({ cleared: true, previous: [eventOf(first, 1)] });
    expect((await lowered(feed, 'k'))[0]?.previous).toEqual([eventOf(cleared, 0)]);
    expect(first.patch.ops[1]).toMatchObject({ previous: [] });
  });

  it('names both sides of a set and a concurrent clear, whichever wins', async () => {
    const wins = seeded().feed;
    const rivalSet = wins.append('w2', [new NodePropSet('x', 'k', 9)]);
    const lastClear = wins.append('w3', [new PropertyClear('x', 'k')]);
    const both = (await clearOf(wins, 'k'))?.previous ?? [];
    expect(both).toEqual(expect.arrayContaining([eventOf(rivalSet, 0), eventOf(lastClear, 0)]));

    const loses = new MemoryConeFeed(GRAPH);
    loses.append('w1', [new NodeAdd('x', new Dot('w1', 1))]);
    const lost = loses.append('w2', [new PropertyClear('x', 'k')]);
    const winner = loses.append('w3', [new NodePropSet('x', 'k', 9)]);
    expect((await clearOf(loses, 'k'))?.previous).toEqual([eventOf(lost, 0), eventOf(winner, 0)]);
  });

  it('names a clear that a later set overruled, so a walk at the basis before the clear finds the first set (#1669)', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    const set = feed.append('w1', [new NodeAdd('x', new Dot('w1', 1)), new NodePropSet({ node: 'x', key: 'k', value: 'A', previous: [] })]);
    const cleared = feed.append('w1', [new PropertyClear({ node: 'x', key: 'k', previous: [eventOf(set, 1)] })]);
    feed.append('w2', [new NodeAdd('y', new Dot('w2', 1))]);
    feed.append('w2', [new NodeAdd('z', new Dot('w2', 2))]);
    const rival = feed.append('w2', [new NodePropSet({ node: 'x', key: 'k', value: 'B', previous: [] })]);
    expect((await clearOf(feed, 'k'))?.previous).toEqual([eventOf(cleared, 0), eventOf(rival, 0)]);
    const cone = laneOf(feed);
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
    const record = await cone.reader.node(basis.root, 'x');
    expect(record.concurrency.overruledClears('k').events).toEqual([eventOf(cleared, 0)]);
    expect(record.concurrency.register('k').members.map((member) => member.value)).toEqual(['B']);
    expect(ConePluralityReader.register(record, 'k')).toBeNull();
  });

  it('names every version of a plural register', async () => {
    const { feed, first } = seeded();
    const rival = feed.append('w2', [new NodePropSet('x', 'k', 9)]);
    const previous = (await clearOf(feed, 'k'))?.previous ?? [];
    expect(previous).toHaveLength(2);
    expect(previous).toEqual(expect.arrayContaining([eventOf(first, 1), eventOf(rival, 0)]));
  });

  it('links the clear of each key that a node put leaves out', async () => {
    const { feed, first } = seeded();
    const { ops } = (await captured(feed, NODE_X)).putNode('x', { other: 1 });
    expect(ops.filter((op) => op instanceof PropertyClear)).toMatchObject([{ key: 'k', previous: [eventOf(first, 1)] }]);
  });

  it('links the clear of edge content, which writes null to each edge register', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    const added = feed.append('w1', [
      new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ ...EDGE, dot: new Dot('w1', 3) }),
      new EdgePropSet({ ...EDGE, key: '_content', value: 'asset:one' }),
    ]);
    const builder = await captured(feed, new ConeWriteTargets({ nodes: [], edges: [EDGE] }));
    builder.clearEdgeContent(EDGE.from, EDGE.to, EDGE.label);
    const sets = builder.ops.filter((op): op is EdgePropSet => op instanceof EdgePropSet);
    expect(sets.map((op) => [op.value, op.previous])).toEqual([[null, [eventOf(added, 3)]], [null, []], [null, []]]);
  });

  it('records no link when the write captured no cone basis', () => {
    const builder = builderOf('alice');
    builder.addNode('x').clearProperty('x', 'k');
    const clear = builder.ops.find((op) => op instanceof PropertyClear);
    expect(clear).toBeDefined();
    expect(clear).not.toHaveProperty('previous');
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

  it('links each content property of a node on the first attach, the second attach and the clear', async () => {
    const { feed } = seeded();
    const target = new ConeWriteTargets({ nodes: ['x'], edges: [] });
    const payload = new ContentAttachmentPayload({ handle: new ContentAttachmentHandle('asset:one'), mime: null, size: null });
    const attached = await captured(feed, target);
    attached.attachStagedContent('x', payload);
    const sets = attached.ops.filter((op): op is NodePropSet => op instanceof NodePropSet);
    expect(sets).toHaveLength(3);
    expect(sets.map((op) => op.previous)).toEqual([[], [], []]);
    const entry = feed.append('w1', [...sets]);
    const again = await captured(feed, target);
    again.attachStagedContent('x', payload);
    expect(again.ops.map((op) => (op instanceof NodePropSet ? op.previous : null))).toEqual([0, 1, 2].map((index) => [eventOf(entry, index)]));
    const cleared = await captured(feed, target);
    cleared.clearContent('x');
    expect(cleared.ops.map((op) => (op instanceof NodePropSet ? op.previous : null))).toEqual([0, 1, 2].map((index) => [eventOf(entry, index)]));
  });

  it('records no link for an allocated subject, because an imported id can give it earlier history', async () => {
    const id = allocateEntitySubject('note', new Dot('alice', 1));
    const feed = new MemoryConeFeed(GRAPH);
    feed.append('w1', [new NodeAdd(id, new Dot('w1', 1)), new NodePropSet(id, 'k', 'imported')]);
    const builder = await captured(feed, new ConeWriteTargets({ nodes: [], edges: [] }));
    builder.addEntityAuto('note', { k: 'new' });
    const [set] = builder.ops.filter((op) => op instanceof NodePropSet);
    expect(set).toMatchObject({ node: id, key: 'k', value: 'new' });
    expect(set).not.toHaveProperty('previous');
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
