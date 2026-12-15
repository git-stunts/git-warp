import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeRecordKey from '../../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeSharedDotObstruction from '../../../../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import CausalClosureWitness from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import DotMembershipAssessment, {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness, {
  E_DERIVATION_DOT_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../../../../src/domain/types/ops/unions.ts';
import { live } from '../../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';

let shaCounter = 0;

function appendCustom(
  feed: MemoryConeFeed,
  spec: Readonly<{
    readonly writer: string;
    readonly lamport: number;
    readonly context: Record<string, number>;
    readonly ops: readonly PatchOp[];
    readonly observed?: readonly PatchEntry[];
    readonly sha?: string;
  }>,
): PatchEntry {
  shaCounter += 1;
  const sha = spec.sha ?? `e${shaCounter.toString(16).padStart(39, '0')}`;
  const observedFrontier = spec.observed === undefined
    ? undefined
    : new ObservedWriteFrontier(
      LANE,
      spec.observed.map((entry) => ObservedWriterHead.fromEntry(entry.patch.writer, entry.sha, entry)),
    );
  const entry = new PatchEntry({
    sha,
    patch: new Patch({
      writer: spec.writer,
      lamport: spec.lamport,
      context: spec.context,
      ops: [...spec.ops],
      ...(observedFrontier === undefined ? {} : { observedFrontier }),
    }),
  });
  const chain = feed.chains.get(spec.writer) ?? [];
  chain.push(entry);
  feed.chains.set(spec.writer, chain);
  return entry;
}

async function deriveWitnessed(
  store: InMemoryConeRecordStore,
  feed: MemoryConeFeed,
  frontier: ReadonlyMap<string, string>,
): Promise<WitnessedFrontierDerivation> {
  const result = await new FrontierDerivationService({ lane: LANE, store, feed }).verifyWitnessedFrontier({ frontier });
  expect(result).toBeInstanceOf(WitnessedFrontierDerivation);
  if (!(result instanceof WitnessedFrontierDerivation)) {
    throw new Error('Expected WitnessedFrontierDerivation');
  }
  return result;
}

describe('ExactDotMembershipWitness and DotMembershipAssessment', () => {
  it('Exp 15a: positively refutes a never-minted dot against live tips and classifies missing-evidence offline', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendCustom(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    });
    const a2 = appendCustom(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observed: [a1],
    });
    const z1 = appendCustom(feed, {
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observed: [a2],
    });
    const tips = new Map([['alice', a2.sha], ['zane', z1.sha]]);

    const witnessed = await deriveWitnessed(store, feed, tips);
    expect(witnessed.causalClosure.status).toBe('closed');
    expect(witnessed.dotMembership.status).toBe('unresolved');
    expect(witnessed.dotMembership.pagesRead).toBe(2);

    // Existing ConeFold semantics preserved: unowned remover claim is recorded in ConeDotPage.
    const dotSnap = await store.readRecords(witnessed.derivation.root, [ConeRecordKey.forDotPage('node', 'alice', 0)]);
    const claim2 = dotSnap.dotPage('node', 'alice', 0).claim(2);
    expect([...claim2.owners]).toEqual([]);
    expect([...claim2.removers]).toEqual(['task:target']);

    const liveAssessment = witnessed.assessDotMembership(tips);
    expect(Object.isFrozen(liveAssessment)).toBe(true);
    expect(liveAssessment.status).toBe('positively-refuted');
    expect(liveAssessment.isVerified).toBe(false);
    expect(liveAssessment.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(liveAssessment.discrepancies).toEqual([{
      patchSha: z1.sha,
      patchWriter: 'zane',
      writer: 'alice',
      counter: 2,
      target: { kind: 'set', set: 'node' },
      classification: 'refuted-never-minted',
      witnessedInSet: null,
    }]);

    const offline = witnessed.assessDotMembership(null);
    expect(offline.status).toBe('missing-evidence');
    expect(offline.isVerified).toBe(false);
    expect(offline.obstructionCode).toBe(E_DERIVATION_DOT_MISSING_EVIDENCE);
    expect(offline.discrepancies[0]?.classification).toBe('missing-evidence');

    // Mixed discrepancies (missing-evidence for 'aaa' + refuted-never-minted for 'alice') resolve to 'positively-refuted'.
    const zMixed = appendCustom(feed, {
      writer: 'zmixed',
      lamport: 4,
      context: { alice: 2 },
      ops: [new NodeRemove('task:mixed', ['aaa:1', 'alice:2'])],
      observed: [a2],
    });
    const mixedTips = new Map([['alice', a2.sha], ['zmixed', zMixed.sha]]);
    const mixedWitnessed = await deriveWitnessed(store, feed, mixedTips);
    const mixedAssessment = mixedWitnessed.assessDotMembership(mixedTips);
    expect(mixedAssessment.status).toBe('positively-refuted');
    expect(mixedAssessment.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(mixedAssessment.discrepancies.map((d) => `${d.writer}:${d.classification}`)).toEqual([
      'aaa:missing-evidence',
      'alice:refuted-never-minted',
    ]);
  });

  it('Exp 15b: marks dots minted outside the captured cut as missing-evidence and heals on extended()', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendCustom(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    });
    const a2 = appendCustom(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observed: [a1],
    });
    const a3 = appendCustom(feed, {
      writer: 'alice',
      lamport: 3,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a2', new Dot('alice', 2))],
      observed: [a2],
    });
    const z1 = appendCustom(feed, {
      writer: 'zane',
      lamport: 4,
      context: { alice: 2 },
      ops: [new NodeRemove('task:a2', ['alice:2'])],
    });

    const tornTips = new Map([['alice', a2.sha], ['zane', z1.sha]]);
    const liveTips = new Map([['alice', a3.sha], ['zane', z1.sha]]);
    const torn = await deriveWitnessed(store, feed, tornTips);

    const againstLive = torn.assessDotMembership(liveTips);
    expect(againstLive.status).toBe('missing-evidence');
    expect(againstLive.obstructionCode).toBe(E_DERIVATION_DOT_MISSING_EVIDENCE);
    expect(againstLive.discrepancies[0]?.classification).toBe('missing-evidence');

    // Derive full frontier root and heal the prior unresolved claim via extended().
    const full = await deriveWitnessed(store, feed, liveTips);
    const healed = await torn.dotMembership.extended([a3], store, full.derivation.root);
    expect(healed.status).toBe('verified');
    expect(healed.unresolvedClaims).toEqual([]);
    expect(healed.pagesRead).toBe(2);

    // Claim referencing a counter above coveredClock or an omitted writer stays missing-evidence even when live tips match.
    const zFuture = appendCustom(feed, {
      writer: 'zfuture',
      lamport: 5,
      context: { alice: 1 },
      ops: [new NodeRemove('task:future', ['alice:9', 'ghost:1'])],
    });
    const futureTips = new Map([['alice', a1.sha], ['zfuture', zFuture.sha]]);
    const futureWitnessed = await deriveWitnessed(store, feed, futureTips);
    const futureAssessment = futureWitnessed.assessDotMembership(futureTips);
    expect(futureAssessment.status).toBe('missing-evidence');
    expect(futureAssessment.discrepancies.map((item) => item.classification)).toEqual([
      'missing-evidence',
      'missing-evidence',
    ]);
  });

  it('Exp 15c: preserves #1120 same-OR-Set ConeSharedDotObstruction and refutes wrong-OR-Set in both directions', async () => {
    // 15c-i: Same OR-Set wrong entity -> ConeSharedDotObstruction returned unchanged.
    const sameStore = new InMemoryConeRecordStore();
    const sameFeed = new MemoryConeFeed(LANE);
    const s1 = appendCustom(sameFeed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 2 },
      ops: [
        new NodeAdd('task:a1', new Dot('alice', 1)),
        new NodeAdd('task:other', new Dot('alice', 2)),
      ],
    });
    const sZane = appendCustom(sameFeed, {
      writer: 'zane',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observed: [s1],
    });
    const obstructed = await new FrontierDerivationService({
      lane: LANE,
      store: sameStore,
      feed: sameFeed,
    }).verifyWitnessedFrontier({ frontier: new Map([['alice', s1.sha], ['zane', sZane.sha]]) });
    expect(obstructed).toBeInstanceOf(ConeSharedDotObstruction);
    if (obstructed instanceof ConeSharedDotObstruction) {
      expect(obstructed.elements).toEqual(['task:other', 'task:target']);
    }

    // 15c-ii: Wrong OR-Set (node remove citing edge dot AND edge remove citing node dot).
    const crossStore = new InMemoryConeRecordStore();
    const crossFeed = new MemoryConeFeed(LANE);
    const c1 = appendCustom(crossFeed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 3 },
      ops: [
        new NodeAdd('task:target', new Dot('alice', 1)),
        new NodeAdd('task:a3', new Dot('alice', 3)),
        new EdgeAdd({ from: 'task:target', to: 'task:a3', label: 'rel', dot: new Dot('alice', 2) }),
      ],
    });
    const cZane = appendCustom(crossFeed, {
      writer: 'zane',
      lamport: 2,
      context: { alice: 3 },
      ops: [
        new NodeRemove('task:target', ['alice:2']),
        new EdgeRemove({ from: 'task:target', to: 'task:a3', label: 'rel', observedDots: ['alice:1'] }),
      ],
      observed: [c1],
    });
    const crossTips = new Map([['alice', c1.sha], ['zane', cZane.sha]]);
    const crossWitnessed = await deriveWitnessed(crossStore, crossFeed, crossTips);

    const crossOffline = crossWitnessed.assessDotMembership(null);
    expect(crossOffline.status).toBe('positively-refuted');
    expect(crossOffline.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(crossOffline.discrepancies).toEqual([
      {
        patchSha: cZane.sha,
        patchWriter: 'zane',
        writer: 'alice',
        counter: 1,
        target: { kind: 'set', set: 'edge' },
        classification: 'refuted-wrong-or-set',
        witnessedInSet: 'node',
      },
      {
        patchSha: cZane.sha,
        patchWriter: 'zane',
        writer: 'alice',
        counter: 2,
        target: { kind: 'set', set: 'node' },
        classification: 'refuted-wrong-or-set',
        witnessedInSet: 'edge',
      },
    ]);
  });

  it('Exp 15d & 15e: verifies previously minted then removed dots and zero-read legitimate allocation gaps', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendCustom(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 2 },
      ops: [new NodeAdd('task:target', new Dot('alice', 2))],
    });
    const b1 = appendCustom(feed, {
      writer: 'bob',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observed: [a1],
    });
    const z1 = appendCustom(feed, {
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observed: [a1, b1],
    });
    const removedTips = new Map([['alice', a1.sha], ['bob', b1.sha], ['zane', z1.sha]]);
    const removed = await deriveWitnessed(store, feed, removedTips);
    expect(removed.dotMembership.status).toBe('verified');
    expect(removed.dotMembership.unresolvedClaims).toEqual([]);
    const verifiedAssessment = removed.assessDotMembership(removedTips);
    expect(verifiedAssessment.status).toBe('verified');
    expect(verifiedAssessment.isVerified).toBe(true);
    expect(verifiedAssessment.obstructionCode).toBeNull();

    // Legitimate property-only allocation gap performs zero dot-page reads.
    const gapStore = new InMemoryConeRecordStore();
    const gapFeed = new MemoryConeFeed(LANE);
    const gA1 = appendCustom(gapFeed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    });
    const gA2 = appendCustom(gapFeed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodePropSet('task:a1', 'v', 2)],
      observed: [gA1],
    });
    const gZ1 = appendCustom(gapFeed, {
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeAdd('task:z1', new Dot('zane', 1))],
      observed: [gA2],
    });
    const gapTips = new Map([['alice', gA2.sha], ['zane', gZ1.sha]]);
    const gapWitnessed = await deriveWitnessed(gapStore, gapFeed, gapTips);
    expect(gapWitnessed.causalClosure.status).toBe('closed');
    expect(gapWitnessed.dotMembership.status).toBe('verified');
    expect(gapWitnessed.dotMembership.pagesRead).toBe(0);
    expect(gapWitnessed.assessDotMembership(gapTips).isVerified).toBe(true);
  });

  it('verifies ReferenceAttach node-owner vs edge-owner closure sets, claim deduplication, and deterministic sorting', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendCustom(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 3 },
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)),
        new NodeAdd('n2', new Dot('alice', 2)),
        new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 3) }),
      ],
    });
    const nodeAttachOk = appendCustom(feed, {
      writer: 'bob',
      lamport: 2,
      context: { alice: 1 },
      ops: [
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('n1'),
          slot: new AttachmentKey('slot-node'),
          reference: live('team/child'),
          observed: ['alice:1'],
          dots: [],
        }),
      ],
      observed: [a1],
    });
    const edgeAttachOk = appendCustom(feed, {
      writer: 'carol',
      lamport: 2,
      context: { alice: 3 },
      ops: [
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: EdgeRecord.fromLegacyEdge({ from: 'n1', to: 'n2', label: 'rel' }),
          slot: new AttachmentKey('slot-edge'),
          reference: live('team/child'),
          observed: ['alice:1', 'alice:3'],
          dots: [],
        }),
      ],
      observed: [a1],
    });

    // Node-owner ReferenceAttach targets the node set (reading node + edge pages for cross-OR-Set detection).
    const nodeVerified = await deriveWitnessed(store, feed, new Map([['alice', a1.sha], ['bob', nodeAttachOk.sha]]));
    expect(nodeVerified.dotMembership.status).toBe('verified');
    expect(nodeVerified.dotMembership.pagesRead).toBe(2);

    // Edge-owner closure queries both node and edge pages (pagesRead === 2) and accepts dots from either set.
    const edgeVerified = await deriveWitnessed(store, feed, new Map([['alice', a1.sha], ['carol', edgeAttachOk.sha]]));
    expect(edgeVerified.dotMembership.status).toBe('verified');
    expect(edgeVerified.dotMembership.pagesRead).toBe(2);

    // Unresolved ReferenceAttach claims + duplicate claim dedup + compareClaims across all tiebreak levels.
    const dupSha1 = '1'.repeat(40);
    const dupSha2 = '2'.repeat(40);
    const bobUnresolved = appendCustom(feed, {
      writer: 'bob',
      lamport: 3,
      context: { alice: 3 },
      ops: [
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('n1'),
          slot: new AttachmentKey('slot-node-miss'),
          reference: live('team/child'),
          observed: ['alice:3'],
          dots: [],
        }),
      ],
    });
    const zaneDupA = appendCustom(feed, {
      writer: 'zane',
      lamport: 4,
      context: { alice: 3 },
      sha: dupSha2,
      ops: [
        new NodeRemove('n1', ['alice:9', 'alice:9', 'carol:4']),
        new EdgeRemove({ from: 'n1', to: 'n2', label: 'rel', observedDots: ['alice:9'] }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: EdgeRecord.fromLegacyEdge({ from: 'n1', to: 'n2', label: 'rel' }),
          slot: new AttachmentKey('slot-edge-miss'),
          reference: live('team/child'),
          observed: ['alice:9'],
          dots: [],
        }),
      ],
    });
    const zaneDupB = appendCustom(feed, {
      writer: 'zane',
      lamport: 5,
      context: { alice: 3 },
      sha: dupSha1,
      ops: [new NodeRemove('n1', ['alice:9', 'alice:5'])],
    });

    const multi = await ExactDotMembershipWitness.fromGenesis(
      [zaneDupA, zaneDupB, bobUnresolved],
      store,
      edgeVerified.derivation.root,
    );
    expect(multi.status).toBe('unresolved');
    expect(multi.unresolvedClaims[0]).toEqual({
      patchSha: bobUnresolved.sha,
      patchWriter: 'bob',
      writer: 'alice',
      counter: 3,
      target: { kind: 'set', set: 'node' },
      intrinsicFinding: 'wrong-or-set',
      witnessedInSet: 'edge',
    });

    // Node-owner ReferenceAttach observing an edge dot is positively refuted both offline and online.
    const bobOnlyWitness = await ExactDotMembershipWitness.fromGenesis(
      [bobUnresolved],
      store,
      edgeVerified.derivation.root,
    );
    const bobOnlyFrontier = new ConeFrontier(new Map([
      ['alice', new ConeWriterPosition(a1.sha, 1)],
      ['bob', new ConeWriterPosition(bobUnresolved.sha, 3)],
    ]));
    const bobOnlyClosure = CausalClosureWitness.fromGenesis([a1, bobUnresolved], bobOnlyFrontier);
    const bobOffline = DotMembershipAssessment.evaluate({
      frontier: bobOnlyFrontier,
      causalClosure: bobOnlyClosure,
      dotMembership: bobOnlyWitness,
      liveTips: null,
    });
    const bobOnline = DotMembershipAssessment.evaluate({
      frontier: bobOnlyFrontier,
      causalClosure: bobOnlyClosure,
      dotMembership: bobOnlyWitness,
      liveTips: new Map([['alice', a1.sha], ['bob', bobUnresolved.sha]]),
    });
    for (const assessment of [bobOffline, bobOnline]) {
      expect(assessment.status).toBe('positively-refuted');
      expect(assessment.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
      expect(assessment.discrepancies).toEqual([{
        patchSha: bobUnresolved.sha,
        patchWriter: 'bob',
        writer: 'alice',
        counter: 3,
        target: { kind: 'set', set: 'node' },
        classification: 'refuted-wrong-or-set',
        witnessedInSet: 'edge',
      }]);
    }

    expect(multi.unresolvedClaims.map((c) => `${c.patchWriter}|${c.writer}|${String(c.counter)}|${c.target.kind === 'set' ? c.target.set : c.target.sets.join(',')}|${c.patchSha}`)).toEqual([
      `bob|alice|3|node|${bobUnresolved.sha}`,
      `zane|alice|5|node|${dupSha1}`,
      `zane|alice|9|node,edge|${dupSha2}`,
      `zane|alice|9|edge|${dupSha2}`,
      `zane|alice|9|node|${dupSha1}`,
      `zane|alice|9|node|${dupSha2}`,
      `zane|carol|4|node|${dupSha2}`,
    ]);

    // Extending with the same patch deduplicates prior unresolved claims cleanly.
    const reExtended = await multi.extended([zaneDupB], store, edgeVerified.derivation.root);
    expect(reExtended.unresolvedClaims).toEqual(multi.unresolvedClaims);
  });

  it('enforces unwitnessed fail-closed guards, runtime instanceof validation, and zero extra reads on verifyFrontier', async () => {
    const store = new InMemoryConeRecordStore();
    const emptyRoot = ConeBasis.empty().root;

    const unwitnessedDot = ExactDotMembershipWitness.unwitnessed();
    expect(Object.isFrozen(unwitnessedDot)).toBe(true);
    expect(unwitnessedDot.status).toBe('unwitnessed');
    expect(unwitnessedDot.unresolvedClaims).toEqual([]);
    expect(unwitnessedDot.pagesRead).toBe(0);
    await expect(unwitnessedDot.extended([], store, emptyRoot)).rejects.toMatchObject({
      code: E_DERIVATION_DOT_UNWITNESSED,
    });
    // @ts-expect-error runtime guard for non-ConeRoot callers
    await expect(ExactDotMembershipWitness.fromGenesis([], store, {})).rejects.toThrow(ConeRecordError);

    // DotMembershipAssessment across unwitnessed, unwitnessed-causalClosure fallback, mixed discrepancy priority, and runtime guards.
    const unwitnessedAssessment = DotMembershipAssessment.evaluate({
      frontier: ConeFrontier.empty(),
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: unwitnessedDot,
      liveTips: null,
    });
    expect(unwitnessedAssessment.status).toBe('unwitnessed');
    expect(unwitnessedAssessment.isVerified).toBe(false);
    expect(unwitnessedAssessment.obstructionCode).toBe(E_DERIVATION_DOT_UNWITNESSED);
    expect(unwitnessedAssessment.discrepancies).toEqual([]);

    // Unwitnessed CausalClosureWitness has empty witnessedClockCounters (fallback ?? 0) -> missing-evidence even when tip matches.
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendCustom(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    });
    const b1 = appendCustom(feed, {
      writer: 'bob',
      lamport: 2,
      context: { alice: 1 },
      ops: [new NodeRemove('n1', ['alice:1']), new NodeRemove('n2', ['alice:2'])],
      observed: [a1],
    });
    const tips = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    const unwitnessedClosureFallback = DotMembershipAssessment.evaluate({
      frontier: new ConeFrontier(new Map([['alice', new ConeWriterPosition(a1.sha, 1)]])),
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: witnessed.dotMembership,
      liveTips: new Map([['alice', a1.sha]]),
    });
    expect(unwitnessedClosureFallback.status).toBe('missing-evidence');
    expect(unwitnessedClosureFallback.discrepancies[0]?.classification).toBe('missing-evidence');

    // Runtime instanceof guards on DotMembershipAssessment.evaluate.
    // @ts-expect-error runtime guard for non-ConeFrontier
    expect(() => DotMembershipAssessment.evaluate({ frontier: {}, causalClosure: witnessed.causalClosure, dotMembership: witnessed.dotMembership, liveTips: null })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-CausalClosureWitness
    expect(() => DotMembershipAssessment.evaluate({ frontier: witnessed.derivation.frontier, causalClosure: {}, dotMembership: witnessed.dotMembership, liveTips: null })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-ExactDotMembershipWitness
    expect(() => DotMembershipAssessment.evaluate({ frontier: witnessed.derivation.frontier, causalClosure: witnessed.causalClosure, dotMembership: {}, liveTips: null })).toThrow(ConeRecordError);

    // Runtime instanceof guards on WitnessedFrontierDerivation.
    expect(Object.isFrozen(witnessed)).toBe(true);
    // @ts-expect-error runtime guard for non-VerifiedDerivationRecord
    expect(() => new WitnessedFrontierDerivation({ derivation: {}, causalClosure: witnessed.causalClosure, dotMembership: witnessed.dotMembership })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-CausalClosureWitness
    expect(() => new WitnessedFrontierDerivation({ derivation: witnessed.derivation, causalClosure: {}, dotMembership: witnessed.dotMembership })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-ExactDotMembershipWitness
    expect(() => new WitnessedFrontierDerivation({ derivation: witnessed.derivation, causalClosure: witnessed.causalClosure, dotMembership: {} })).toThrow(ConeRecordError);

    // Persisted Layout-8 witness metadata (#1501): verifyFrontier and verifyWitnessedFrontier perform the same
    // record reads and writes, persist identical whole-basis witnesses, and assessDotMembership reads zero extra records.
    const plainStore = new InMemoryConeRecordStore();
    const witnessedStore = new InMemoryConeRecordStore();
    const plain = await new FrontierDerivationService({ lane: LANE, store: plainStore, feed }).verifyFrontier({ frontier: tips });
    const withWitness = await deriveWitnessed(witnessedStore, feed, tips);

    expect(plain).toBeInstanceOf(VerifiedDerivationRecord);
    if (!(plain instanceof VerifiedDerivationRecord)) {
      throw new Error('Expected VerifiedDerivationRecord');
    }
    expect(withWitness.derivation.root.equals(plain.root)).toBe(true);
    expect(plain.basis.witness).not.toBeNull();
    expect(withWitness.derivation.basis.equals(plain.basis)).toBe(true);
    expect(withWitness.dotMembership.pagesRead).toBe(2);
    expect(witnessedStore.recordWrites).toBe(plainStore.recordWrites);
    expect(witnessedStore.recordReads).toBe(plainStore.recordReads);

    const readsBeforeAssess = witnessedStore.recordReads;
    withWitness.assessDotMembership(tips);
    expect(witnessedStore.recordReads).toBe(readsBeforeAssess);
  });
});
