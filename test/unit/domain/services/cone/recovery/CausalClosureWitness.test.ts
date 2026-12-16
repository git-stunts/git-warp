import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import CausalClosureWitness, {
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_CAUSAL_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../../../../src/domain/types/ops/unions.ts';
import { live, owned } from '../../../../../helpers/graphReferenceFixtures.ts';

const LANE = 'events';

let shaSeq = 0;

function nextSha(prefix: string): string {
  shaSeq += 1;
  return `${prefix}${shaSeq.toString(16).padStart(40 - prefix.length, '0')}`;
}

function makeEntry(spec: Readonly<{
  readonly writer: string;
  readonly lamport: number;
  readonly context: Record<string, number>;
  readonly ops: readonly PatchOp[];
  readonly observed?: readonly PatchEntry[];
  readonly sha?: string;
}>): PatchEntry {
  const observedFrontier = spec.observed === undefined
    ? undefined
    : new ObservedWriteFrontier(
      LANE,
      spec.observed.map((entry) => ObservedWriterHead.fromEntry(entry.patch.writer, entry.sha, entry)),
    );
  return new PatchEntry({
    sha: spec.sha ?? nextSha('a'),
    patch: new Patch({
      writer: spec.writer,
      lamport: spec.lamport,
      context: spec.context,
      ops: [...spec.ops],
      ...(observedFrontier === undefined ? {} : { observedFrontier }),
    }),
  });
}

function frontierOf(entries: readonly PatchEntry[]): ConeFrontier {
  const positions = new Map<string, ConeWriterPosition>();
  for (const entry of entries) {
    positions.set(entry.patch.writer, new ConeWriterPosition(entry.sha, entry.patch.lamport));
  }
  return new ConeFrontier(positions);
}

describe('CausalClosureWitness', () => {
  it('constructs a frozen fail-closed unwitnessed witness and refuses extension without genesis audit', () => {
    const unwitnessed = CausalClosureWitness.unwitnessed();
    expect(Object.isFrozen(unwitnessed)).toBe(true);
    expect(Object.isFrozen(unwitnessed.gaps)).toBe(true);
    expect(unwitnessed.status).toBe('unwitnessed');
    expect(unwitnessed.isClosed).toBe(false);
    expect(unwitnessed.obstructionCode).toBe(E_DERIVATION_CAUSAL_UNWITNESSED);
    expect(unwitnessed.witnessedClockCounters.size).toBe(0);
    expect(unwitnessed.witnessedLamports.size).toBe(0);
    expect(unwitnessed.mintedMaxDots.size).toBe(0);
    expect(unwitnessed.requiredMaxDots.size).toBe(0);
    expect(unwitnessed.requiredLamports.size).toBe(0);
    expect(unwitnessed.gaps).toEqual([]);

    expect(() => unwitnessed.extended([], ConeFrontier.empty())).toThrow(ConeRecordError);
    try {
      unwitnessed.extended([], ConeFrontier.empty());
    } catch (error) {
      expect(error).toBeInstanceOf(ConeRecordError);
      if (error instanceof ConeRecordError) {
        expect(error.code).toBe(E_DERIVATION_CAUSAL_UNWITNESSED);
      }
    }
  });

  it('validates that frontier is a ConeFrontier on fromGenesis and extended', () => {
    const empty = CausalClosureWitness.fromGenesis([], ConeFrontier.empty());
    expect(empty.status).toBe('closed');
    expect(empty.isClosed).toBe(true);
    expect(empty.obstructionCode).toBeNull();

    // @ts-expect-error runtime guard for non-ConeFrontier callers
    expect(() => CausalClosureWitness.fromGenesis([], {})).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-ConeFrontier callers
    expect(() => empty.extended([], {})).toThrow(ConeRecordError);
  });

  it('catches Experiment 14a torn dot and Lamport gaps, resists delta laundering, and heals on extension', () => {
    const alice1 = makeEntry({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:dep', new Dot('alice', 1)), new NodePropSet('task:dep', 'phase', 'init')],
    });
    const bob1 = makeEntry({
      writer: 'bob',
      lamport: 1,
      context: { bob: 1 },
      ops: [new NodeAdd('task:bob', new Dot('bob', 1))],
    });
    const alice2 = makeEntry({
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [new NodeAdd('task:child', new Dot('alice', 2)), new NodePropSet('task:dep', 'phase', 'ready')],
      observed: [alice1],
    });
    const zane1 = makeEntry({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [
        new NodeAdd('task:zane', new Dot('zane', 1)),
        new EdgeAdd({ from: 'task:zane', to: 'task:child', label: 'depends-on', dot: new Dot('zane', 2) }),
      ],
      observed: [alice2],
    });

    const w0 = CausalClosureWitness.fromGenesis([bob1, alice1], frontierOf([alice1, bob1]));
    expect(w0.status).toBe('closed');
    expect(w0.isClosed).toBe(true);
    expect(w0.obstructionCode).toBeNull();
    expect([...w0.mintedMaxDots.entries()]).toEqual([['alice', 1], ['bob', 1]]);
    expect([...w0.witnessedClockCounters.entries()]).toEqual([['alice', 1], ['bob', 1]]);

    // Torn frontier omits alice2 while including zane1 which depends on alice@2 (dot + lamport).
    const wTorn = w0.extended([zane1], frontierOf([alice1, bob1, zane1]));
    expect(wTorn.status).toBe('torn-causal-gap');
    expect(wTorn.isClosed).toBe(false);
    expect(wTorn.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(wTorn.gaps).toEqual([
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'dot', required: 2, covered: 1 },
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'lamport', required: 2, covered: 1 },
    ]);
    expect(wTorn.mintedMaxDots.get('zane')).toBe(2);
    expect(wTorn.requiredMaxDots.get('alice')).toBe(2);
    expect(wTorn.requiredLamports.get('alice')).toBe(2);

    // Delta laundering: extending with an unrelated clean bob2 delta preserves the alice gap.
    const bob2 = makeEntry({
      writer: 'bob',
      lamport: 2,
      context: { bob: 1 },
      ops: [new NodePropSet('task:bob', 'v', 2)],
      observed: [bob1],
    });
    const wLaundered = wTorn.extended([bob2], frontierOf([alice1, bob2, zane1]));
    expect(wLaundered.status).toBe('torn-causal-gap');
    expect(wLaundered.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(wLaundered.gaps).toHaveLength(2);

    // Extending with the missing prerequisite alice2 heals both gaps.
    const wHealed = wLaundered.extended([alice2], frontierOf([alice2, bob2, zane1]));
    expect(wHealed.status).toBe('closed');
    expect(wHealed.isClosed).toBe(true);
    expect(wHealed.obstructionCode).toBeNull();
    expect(wHealed.gaps).toEqual([]);
  });

  it('catches omitted writers (covered=0) and Lamport-vs-dot skew without observedFrontier', () => {
    const carol1 = makeEntry({
      writer: 'carol',
      lamport: 1,
      context: { carol: 1 },
      ops: [new NodeAdd('task:carol', new Dot('carol', 1))],
    });
    const zaneNeedsCarol = makeEntry({
      writer: 'zane',
      lamport: 2,
      context: { carol: 1 },
      ops: [new NodeAdd('task:z', new Dot('zane', 1))],
      observed: [carol1],
    });
    const omitted = CausalClosureWitness.fromGenesis([zaneNeedsCarol], frontierOf([zaneNeedsCarol]));
    expect(omitted.status).toBe('torn-causal-gap');
    expect(omitted.gaps).toEqual([
      { patchSha: zaneNeedsCarol.sha, patchWriter: 'zane', writer: 'carol', dimension: 'dot', required: 1, covered: 0 },
      { patchSha: zaneNeedsCarol.sha, patchWriter: 'zane', writer: 'carol', dimension: 'lamport', required: 1, covered: 0 },
    ]);

    // Lamport-vs-dot skew: alice has lamport 11 with minted dot 1; zane requires alice dot 2 with no observedFrontier.
    const aliceHighLamport = makeEntry({
      writer: 'alice',
      lamport: 11,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    });
    const zaneRemove = makeEntry({
      writer: 'zane',
      lamport: 13,
      context: { alice: 2 },
      ops: [new NodeRemove('task:a2', ['alice:2'])],
    });
    const skewed = CausalClosureWitness.fromGenesis(
      [aliceHighLamport, zaneRemove],
      frontierOf([aliceHighLamport, zaneRemove]),
    );
    expect(skewed.status).toBe('torn-causal-gap');
    expect(skewed.requiredLamports.size).toBe(0);
    expect(skewed.gaps).toEqual([
      { patchSha: zaneRemove.sha, patchWriter: 'zane', writer: 'alice', dimension: 'dot', required: 2, covered: 1 },
    ]);
  });

  it('preserves Experiment 15e-ii non-add self-allocated counter progression separately from mintedMaxDots', () => {
    const alice1 = makeEntry({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    });
    const alice2 = makeEntry({
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodePropSet('task:a1', 'v', 2)],
      observed: [alice1],
    });
    const zane1 = makeEntry({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeAdd('task:z1', new Dot('zane', 1))],
      observed: [alice2],
    });

    const witness = CausalClosureWitness.fromGenesis([alice1, alice2, zane1], frontierOf([alice2, zane1]));
    expect(witness.status).toBe('closed');
    expect(witness.isClosed).toBe(true);
    expect(witness.obstructionCode).toBeNull();
    expect(witness.mintedMaxDots.get('alice')).toBe(1);
    expect(witness.witnessedClockCounters.get('alice')).toBe(2);
    expect(witness.gaps).toEqual([]);
  });

  it('tracks ReferenceAttach reassertion dots, non-increasing updates, and deterministic compareGaps tiebreakers', () => {
    const alice1 = makeEntry({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [
        new NodeAdd('doc:1', new Dot('alice', 1)),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('doc:1'),
          slot: new AttachmentKey('owned-slot'),
          reference: owned('team/child'),
          observed: ['alice:1'],
          dots: [new Dot('alice', 3)],
        }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('doc:1'),
          slot: new AttachmentKey('live-slot'),
          reference: live('team/live'),
          observed: ['alice:1'],
          dots: [],
        }),
      ],
    });
    // Non-increasing context and lower/higher requirement updates exercise max-retention branches.
    const alice2 = makeEntry({
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [new NodePropSet('doc:1', 'k', 'v')],
    });
    const witnessRef = CausalClosureWitness.fromGenesis([alice1, alice2], frontierOf([alice2]));
    expect(witnessRef.status).toBe('closed');
    expect(witnessRef.mintedMaxDots.get('alice')).toBe(3);
    expect(witnessRef.witnessedClockCounters.get('alice')).toBe(3);

    // Deterministic compareGaps tiebreakers across patchWriter, writer, and dimension, plus requirement dominance.
    const missingA = makeEntry({ writer: 'alpha', lamport: 5, context: {}, ops: [] });
    const missingC = makeEntry({ writer: 'carol', lamport: 4, context: {}, ops: [] });
    const missingD = makeEntry({ writer: 'dave', lamport: 2, context: {}, ops: [] });

    const zaneLow = makeEntry({
      writer: 'zane',
      lamport: 6,
      context: { carol: 3, alpha: 4 },
      ops: [],
      observed: [missingA, missingC],
    });
    const zaneLower = makeEntry({
      writer: 'zane',
      lamport: 7,
      context: { alpha: 2, carol: 1 },
      ops: [],
      observed: [new PatchEntry({ sha: nextSha('b'), patch: new Patch({ writer: 'alpha', lamport: 2, context: {}, ops: [] }) })],
    });
    const zaneHigher = makeEntry({
      writer: 'zane',
      lamport: 8,
      context: { alpha: 6 },
      ops: [],
      observed: [new PatchEntry({ sha: nextSha('c'), patch: new Patch({ writer: 'alpha', lamport: 7, context: {}, ops: [] }) })],
    });
    const bobGap = makeEntry({
      writer: 'bob',
      lamport: 3,
      context: { dave: 2 },
      ops: [],
      observed: [missingD],
    });

    const multi = CausalClosureWitness.fromGenesis(
      [zaneLow, zaneLower, zaneHigher, bobGap],
      frontierOf([bobGap, zaneHigher]),
    );
    expect(multi.status).toBe('torn-causal-gap');
    expect(multi.gaps).toEqual([
      { patchSha: bobGap.sha, patchWriter: 'bob', writer: 'dave', dimension: 'dot', required: 2, covered: 0 },
      { patchSha: bobGap.sha, patchWriter: 'bob', writer: 'dave', dimension: 'lamport', required: 2, covered: 0 },
      { patchSha: zaneHigher.sha, patchWriter: 'zane', writer: 'alpha', dimension: 'dot', required: 6, covered: 0 },
      { patchSha: zaneHigher.sha, patchWriter: 'zane', writer: 'alpha', dimension: 'lamport', required: 7, covered: 0 },
      { patchSha: zaneLow.sha, patchWriter: 'zane', writer: 'carol', dimension: 'dot', required: 3, covered: 0 },
      { patchSha: zaneLow.sha, patchWriter: 'zane', writer: 'carol', dimension: 'lamport', required: 4, covered: 0 },
    ]);
  });

  it('breaks equal-required ties deterministically across writer permutations and patchShas', () => {
    const missing = makeEntry({ writer: 'alice', lamport: 5, context: {}, ops: [] });
    const bobReq = makeEntry({
      writer: 'bob',
      lamport: 6,
      context: { alice: 4 },
      ops: [],
      observed: [missing],
      sha: '2'.repeat(40),
    });
    const carolReq = makeEntry({
      writer: 'carol',
      lamport: 6,
      context: { alice: 4 },
      ops: [],
      observed: [missing],
      sha: '1'.repeat(40),
    });
    const writerFrontier = frontierOf([bobReq, carolReq]);

    const bobThenCarol = CausalClosureWitness.fromGenesis([bobReq, carolReq], writerFrontier);
    const carolThenBob = CausalClosureWitness.fromGenesis([carolReq, bobReq], writerFrontier);
    expect(bobThenCarol.gaps).toEqual([
      { patchSha: bobReq.sha, patchWriter: 'bob', writer: 'alice', dimension: 'dot', required: 4, covered: 0 },
      { patchSha: bobReq.sha, patchWriter: 'bob', writer: 'alice', dimension: 'lamport', required: 5, covered: 0 },
    ]);
    expect(carolThenBob.gaps).toEqual(bobThenCarol.gaps);

    // Same patchWriter and equal required: lexicographically smaller patchSha wins regardless of order.
    const bobShaLow = makeEntry({
      writer: 'bob',
      lamport: 6,
      context: { alice: 4 },
      ops: [],
      observed: [missing],
      sha: '1'.repeat(40),
    });
    const bobShaHigh = makeEntry({
      writer: 'bob',
      lamport: 7,
      context: { alice: 4 },
      ops: [],
      observed: [missing],
      sha: '9'.repeat(40),
    });
    const lowThenHigh = CausalClosureWitness.fromGenesis([bobShaLow, bobShaHigh], frontierOf([bobShaHigh]));
    const highThenLow = CausalClosureWitness.fromGenesis([bobShaHigh, bobShaLow], frontierOf([bobShaHigh]));
    expect(lowThenHigh.gaps).toEqual([
      { patchSha: bobShaLow.sha, patchWriter: 'bob', writer: 'alice', dimension: 'dot', required: 4, covered: 0 },
      { patchSha: bobShaLow.sha, patchWriter: 'bob', writer: 'alice', dimension: 'lamport', required: 5, covered: 0 },
    ]);
    expect(highThenLow.gaps).toEqual(lowThenHigh.gaps);
  });

  it('satisfies legacy Lamport context watermarks without inflating witnessedClockCounters and prevents higher-Lamport masking (#1484 R-28)', () => {
    const alice1 = makeEntry({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    });
    const bobRemove = makeEntry({
      writer: 'bob', lamport: 2, context: { alice: 1 },
      ops: [new NodeRemove('n1', ['alice:1'])],
    });
    const carolEdit = makeEntry({
      writer: 'carol', lamport: 3, context: { alice: 1, bob: 2 },
      ops: [new NodePropSet('n1', 'v', 'after-remove')],
    });
    const daveModern = makeEntry({
      writer: 'dave', lamport: 4, context: { alice: 1, bob: 2, carol: 3 },
      ops: [new NodeAdd('n2', new Dot('dave', 1))],
    });

    const closed = CausalClosureWitness.fromGenesis(
      [alice1, bobRemove, carolEdit, daveModern],
      frontierOf([alice1, bobRemove, carolEdit, daveModern]),
    );
    expect(closed.status).toBe('closed');
    expect(closed.witnessedClockCounters.get('bob')).toBeUndefined();
    expect([...(closed.witnessedLamports.get('bob') ?? [])]).toEqual([2]);

    // fromBaseAndDelta + extended / extendedWithBaseClocks preserve and sort witnessedLamports without inflating witnessedClockCounters.
    const seeded = CausalClosureWitness.fromBaseAndDelta({
      baseClockCounters: new Map([['alice', 1]]),
      baseWitnessedLamports: new Map([['bob', [5, 2]]]),
      entries: [carolEdit],
      frontier: frontierOf([alice1, bobRemove, carolEdit]),
    });
    expect(seeded.status).toBe('closed');
    expect(seeded.witnessedClockCounters.get('bob')).toBeUndefined();
    expect([...(seeded.witnessedLamports.get('bob') ?? [])]).toEqual([2, 5]);
    const extended = seeded.extended([daveModern], frontierOf([alice1, bobRemove, carolEdit, daveModern]));
    expect(extended.status).toBe('closed');
    expect([...(extended.witnessedLamports.get('bob') ?? [])]).toEqual([2, 5]);

    // Torn legacy Lamport watermark (bob only witnessed at L2; carol requires bob:5) -> torn-causal-gap.
    const carolTorn = makeEntry({
      writer: 'carol', lamport: 6, context: { bob: 5 }, ops: [],
    });
    const tornLegacy = CausalClosureWitness.fromGenesis(
      [alice1, bobRemove, carolTorn],
      frontierOf([alice1, bobRemove, carolTorn]),
    );
    expect(tornLegacy.status).toBe('torn-causal-gap');
    expect(tornLegacy.gaps).toEqual([
      { patchSha: carolTorn.sha, patchWriter: 'carol', writer: 'bob', dimension: 'dot', required: 5, covered: 0 },
    ]);

    // Multi-requirement non-masking: alice@L11,dot:1 + carol(alice:11, Lamport-satisfied) + zane(alice:2 & alice:3, unsatisfied).
    const aliceSkew = makeEntry({
      writer: 'alice', lamport: 11, context: { alice: 1 },
      ops: [new NodeAdd('a1', new Dot('alice', 1))],
    });
    const carolAt11 = makeEntry({ writer: 'carol', lamport: 12, context: { alice: 11 }, ops: [] });
    const zaneAt3 = makeEntry({ writer: 'zane', lamport: 13, context: { alice: 3 }, ops: [] });
    const zaneAt2 = makeEntry({ writer: 'zane', lamport: 14, context: { alice: 2 }, ops: [] });
    const unmasked = CausalClosureWitness.fromGenesis(
      [aliceSkew, carolAt11, zaneAt3, zaneAt2],
      frontierOf([aliceSkew, carolAt11, zaneAt2]),
    );
    expect(unmasked.status).toBe('torn-causal-gap');
    expect(unmasked.requiredMaxDots.get('alice')).toBe(11);
    expect(unmasked.gaps).toEqual([
      { patchSha: zaneAt3.sha, patchWriter: 'zane', writer: 'alice', dimension: 'dot', required: 3, covered: 1 },
    ]);

    // Thread #5 (R-30): Modern observedFrontier patch requires exact dot counter (Lamport 11 does NOT satisfy modern dot requirement!),
    // and modern 'dot' takes precedence over legacy 'legacy-watermark' on equal required regardless of order.
    const modernAt11 = makeEntry({
      writer: 'mira', lamport: 12, context: { alice: 11 }, ops: [], observed: [aliceSkew],
    });
    const modernOnly = CausalClosureWitness.fromGenesis(
      [aliceSkew, modernAt11],
      frontierOf([aliceSkew, modernAt11]),
    );
    expect(modernOnly.status).toBe('torn-causal-gap');
    expect(modernOnly.gaps).toEqual([
      { patchSha: modernAt11.sha, patchWriter: 'mira', writer: 'alice', dimension: 'dot', required: 11, covered: 1 },
    ]);
    const legacyThenModern = CausalClosureWitness.fromGenesis(
      [aliceSkew, carolAt11, modernAt11],
      frontierOf([aliceSkew, carolAt11, modernAt11]),
    );
    const modernThenLegacy = CausalClosureWitness.fromGenesis(
      [aliceSkew, modernAt11, carolAt11],
      frontierOf([aliceSkew, carolAt11, modernAt11]),
    );
    expect(legacyThenModern.status).toBe('torn-causal-gap');
    expect(legacyThenModern.gaps).toEqual([
      { patchSha: modernAt11.sha, patchWriter: 'mira', writer: 'alice', dimension: 'dot', required: 11, covered: 1 },
    ]);
    expect(modernThenLegacy.gaps).toEqual(legacyThenModern.gaps);
  });
});
