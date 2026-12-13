import { afterEach, describe, expect, it } from 'vitest';
import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import { CONE_CONCURRENT_SET_CAP } from '../../../src/domain/services/cone/ConeConcurrentSet.ts';
import ConePluralityReader from '../../../src/domain/services/cone/ConePluralityReader.ts';
import { Support } from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import { encodeEdgeKey } from '../../../src/domain/services/KeyCodec.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import {
  appendPatch,
  createSpikeRepo,
  disposeSpikeRepos,
  entityAdmissionPatch,
  foldWildcardSubjects,
  listAdmittedEntities,
  observedFrom,
} from '../../helpers/FrontierRelativeRecoveryFixture.ts';

const CASE_TIMEOUT_MS = 180_000;

describe('Spike #1435: differential parity, 20-writer concurrency probe, and negative/scan boundaries (Experiments 8-9)', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 8a: incremental extension over lexicographically interleaved writers matches scratch logically and physically', async () => {
    const repo = await createSpikeRepo();
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice',
      lamport: 1,
      dotCounter: 1,
      subject: 'task:alpha',
      properties: { status: 'draft', owner: 'alice' },
    }));
    const carol1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'carol',
      lamport: 1,
      dotCounter: 1,
      subject: 'task:carol',
      properties: { status: 'open', owner: 'carol' },
    }));

    const f0 = await repo.feed.writerTips(repo.lane);
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });

    // Interleave lexicographically middle writer 'bob' plus concurrent updates on 'alice' and 'carol'.
    await appendPatch(repo, entityAdmissionPatch({
      writer: 'bob',
      lamport: 2,
      dotCounter: 1,
      subject: 'task:bob',
      properties: { status: 'active' },
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    await appendPatch(repo, new Patch({
      writer: 'bob',
      lamport: 3,
      context: {},
      ops: [
        new NodePropSet('task:alpha', 'status', 'bob-raced'),
        new EdgeAdd({ from: 'task:bob', to: 'task:alpha', label: 'depends-on', dot: new Dot('bob', 2) }),
      ],
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 3,
      context: {},
      ops: [new NodePropSet('task:alpha', 'status', 'alice-raced')],
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    await appendPatch(repo, new Patch({
      writer: 'carol',
      lamport: 2,
      context: {},
      ops: [
        new NodePropSet('task:carol', 'status', 'verified'),
        new EdgeAdd({ from: 'task:carol', to: 'task:alpha', label: 'reviews', dot: new Dot('carol', 2) }),
      ],
      observedFrontier: observedFrom(repo.lane, [carol1]),
    }));

    const f1 = await repo.feed.writerTips(repo.lane);
    repo.feed.resetCounts();
    const h1 = await repo.recovery.extendCoverage(h0, f1);
    const incrementalDecoded = repo.feed.patchesDecoded;

    repo.feed.resetCounts();
    const scratch = await repo.recovery.verifyFrontier({ frontier: f1 });
    const scratchDecoded = repo.feed.patchesDecoded;

    console.log('SPIKE_1435_EXP8A', JSON.stringify({
      incrementalDecoded,
      scratchDecoded,
      h1Root: h1.root.revision(),
      scratchRoot: scratch.root.revision(),
      h1BasisRevision: h1.revision,
      scratchBasisRevision: scratch.revision,
    }));

    expect(incrementalDecoded).toBe(4);
    expect(scratchDecoded).toBe(6);

    // Logical parity: nodes, props, edges, plurality, entities(), and StructuralObserver.fold.
    for (const subject of ['task:alpha', 'task:bob', 'task:carol']) {
      const h1Neighbourhood = await repo.reader.neighbourhood(h1.root, subject);
      const scratchNeighbourhood = await repo.reader.neighbourhood(scratch.root, subject);
      expect(h1Neighbourhood.getNodeProps(subject)).toEqual(scratchNeighbourhood.getNodeProps(subject));
    }
    const edgeKey = encodeEdgeKey('task:bob', 'task:alpha', 'depends-on');
    expect((await repo.reader.edge(h1.root, edgeKey)).isAlive()).toBe(true);
    expect((await repo.reader.edge(scratch.root, edgeKey)).isAlive()).toBe(true);

    const h1Plurality = ConePluralityReader.register(await repo.reader.node(h1.root, 'task:alpha'), 'status');
    const scratchPlurality = ConePluralityReader.register(await repo.reader.node(scratch.root, 'task:alpha'), 'status');
    expect(h1Plurality).not.toBeNull();
    expect(h1Plurality).toEqual(scratchPlurality);

    expect(await listAdmittedEntities(repo, h1.basis)).toEqual(['task:alpha', 'task:bob', 'task:carol']);
    expect(await listAdmittedEntities(repo, h1.basis)).toEqual(await listAdmittedEntities(repo, scratch.basis));
    expect(await foldWildcardSubjects(repo, h1.basis)).toEqual(await foldWildcardSubjects(repo, scratch.basis));

    // Physical OID parity.
    expect(h1.root.revision()).toBe(scratch.root.revision());
    expect(h1.revision).toBe(scratch.revision);
  }, CASE_TIMEOUT_MS);

  it('Exp 8b: 20-writer ConeConcurrency counterexample probe (even-first, odd-first, and skewed partial-retirement recovery)', async () => {
    const repo = await createSpikeRepo();
    const base = await appendPatch(repo, entityAdmissionPatch({
      writer: 'base',
      lamport: 1,
      dotCounter: 1,
      subject: 'task:hot',
      properties: { status: 'initial' },
      observedFrontier: observedFrom(repo.lane, []),
    }));

    const writers: string[] = [];
    const writeEntries: PatchEntry[] = [];
    for (let index = 0; index < 20; index += 1) {
      const writer = `w${String(index).padStart(2, '0')}`;
      writers.push(writer);
      writeEntries.push(await appendPatch(repo, new Patch({
        writer,
        lamport: 2,
        context: {},
        ops: [new NodePropSet('task:hot', 'status', `val-${String(index).padStart(2, '0')}`)],
        observedFrontier: observedFrom(repo.lane, [base]),
      })));
    }

    const all20Tips = await repo.feed.writerTips(repo.lane);
    const evenTips = new Map<string, string>([['base', base.sha]]);
    const oddTips = new Map<string, string>([['base', base.sha]]);
    for (let index = 0; index < writers.length; index += 1) {
      const writer = writers[index];
      const entry = writeEntries[index];
      if (writer === undefined || entry === undefined) { continue; }
      if (index % 2 === 0) {
        evenTips.set(writer, entry.sha);
      } else {
        oddTips.set(writer, entry.sha);
      }
    }

    // Schedule 1: Even-first (10 writers) -> extend with odd writers.
    const hEven = await repo.recovery.verifyFrontier({ frontier: evenTips });
    repo.feed.resetCounts();
    const hEvenThenOdd = await repo.recovery.extendCoverage(hEven, all20Tips);
    const evenThenOddDecoded = repo.feed.patchesDecoded;
    const evenThenOddPatchAt = repo.feed.patchAtCalls;

    // Schedule 2: Odd-first (10 writers) -> extend with even writers.
    const hOdd = await repo.recovery.verifyFrontier({ frontier: oddTips });
    repo.feed.resetCounts();
    const hOddThenEven = await repo.recovery.extendCoverage(hOdd, all20Tips);
    const oddThenEvenDecoded = repo.feed.patchesDecoded;
    const oddThenEvenPatchAt = repo.feed.patchAtCalls;

    // Reference: clean scratch fold in canonical writer-id order.
    repo.feed.resetCounts();
    const hScratch20 = await repo.recovery.verifyFrontier({ frontier: all20Tips });
    const scratch20Decoded = repo.feed.patchesDecoded;

    const nodeEven = await repo.reader.node(hEvenThenOdd.root, 'task:hot');
    const nodeOdd = await repo.reader.node(hOddThenEven.root, 'task:hot');
    const nodeScratch = await repo.reader.node(hScratch20.root, 'task:hot');

    const plurEven = ConePluralityReader.register(nodeEven, 'status');
    const plurOdd = ConePluralityReader.register(nodeOdd, 'status');
    const plurScratch = ConePluralityReader.register(nodeScratch, 'status');

    expect(plurScratch).not.toBeNull();
    expect(plurScratch?.overflow).toBe(20 - CONE_CONCURRENT_SET_CAP);
    expect(plurScratch?.siblings).toHaveLength(CONE_CONCURRENT_SET_CAP - 1);
    expect(plurEven).toEqual(plurScratch);
    expect(plurOdd).toEqual(plurScratch);
    expect(nodeEven.props.get('status')?.value).toBe('val-19');
    expect(nodeOdd.props.get('status')?.value).toBe('val-19');
    expect(nodeScratch.props.get('status')?.value).toBe('val-19');

    // Exact physical OID parity for 20 concurrent writers under ConeConcurrency + ConeConcurrencyRecovery.
    expect(hEvenThenOdd.root.revision()).toBe(hScratch20.root.revision());
    expect(hOddThenEven.root.revision()).toBe(hScratch20.root.revision());
    expect(hEvenThenOdd.revision).toBe(hScratch20.revision);
    expect(hOddThenEven.revision).toBe(hScratch20.revision);

    // Schedule 2b (Reverse writerOrder with descending-lamport skew on a second register):
    // Verify writer fold order does not perturb eviction selection or trie OID under skewed lamports.
    const skewedRepo = await createSpikeRepo();
    const skewedBase = await appendPatch(skewedRepo, entityAdmissionPatch({
      writer: 'base',
      lamport: 1,
      dotCounter: 1,
      subject: 'task:skewed',
      properties: { status: 'seed' },
      observedFrontier: observedFrom(skewedRepo.lane, []),
    }));
    const skewedWriters: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const writer = `w${String(index).padStart(2, '0')}`;
      skewedWriters.push(writer);
      await appendPatch(skewedRepo, new Patch({
        writer,
        lamport: 25 - index,
        context: {},
        ops: [new NodePropSet('task:skewed', 'status', `skew-${String(index).padStart(2, '0')}`)],
        observedFrontier: observedFrom(skewedRepo.lane, [skewedBase]),
      }));
    }
    const skewedTips = await skewedRepo.feed.writerTips(skewedRepo.lane);
    const skewedForward = await skewedRepo.recovery.verifyFrontier({
      frontier: skewedTips,
      writerOrder: ['base', ...skewedWriters],
    });
    const skewedReverse = await skewedRepo.recovery.verifyFrontier({
      frontier: skewedTips,
      writerOrder: ['base', ...[...skewedWriters].reverse()],
    });
    expect(skewedReverse.root.revision()).toBe(skewedForward.root.revision());
    expect(skewedReverse.revision).toBe(skewedForward.revision);
    expect(
      ConePluralityReader.register(await skewedRepo.reader.node(skewedReverse.root, 'task:skewed'), 'status'),
    ).toEqual(
      ConePluralityReader.register(await skewedRepo.reader.node(skewedForward.root, 'task:skewed'), 'status'),
    );

    // Schedule 3 (Adversarial partial-retirement recovery):
    // 21st writer 'w20' observes the top 16 writers (w04..w19), leaving w00..w03 evicted in Order A
    // so Order A must trigger 4 direct `patchAt` recovery reads whereas Order B triggers 0.
    const top16Entries = writeEntries.slice(4);
    const w20 = await appendPatch(repo, new Patch({
      writer: 'w20',
      lamport: 10,
      context: {},
      ops: [new NodePropSet('task:hot', 'status', 'val-20-retires-top16')],
      observedFrontier: observedFrom(repo.lane, [base, ...top16Entries]),
    }));
    const all21Tips = await repo.feed.writerTips(repo.lane);

    // Order A: start from H_scratch20 (where w00..w03 are evicted), then extend with w20.
    repo.feed.resetCounts();
    const h21OrderA = await repo.recovery.extendCoverage(hScratch20, all21Tips);
    const orderAPatchAt = repo.feed.patchAtCalls;
    const orderADecoded = repo.feed.patchesDecoded;

    // Order B: start from {base, w04..w19, w20} (no eviction ever occurs), then extend with w00..w03.
    const preRetireTips = new Map<string, string>([['base', base.sha], ['w20', w20.sha]]);
    for (const entry of top16Entries) {
      preRetireTips.set(entry.patch.writer, entry.sha);
    }
    const hPreRetire = await repo.recovery.verifyFrontier({ frontier: preRetireTips });
    repo.feed.resetCounts();
    const h21OrderB = await repo.recovery.extendCoverage(hPreRetire, all21Tips);
    const orderBPatchAt = repo.feed.patchAtCalls;
    const orderBDecoded = repo.feed.patchesDecoded;

    // Reference: scratch fold over all 21 writers in canonical order (triggers recovery when w20 folds last).
    repo.feed.resetCounts();
    const h21Scratch = await repo.recovery.verifyFrontier({ frontier: all21Tips });
    const scratch21PatchAt = repo.feed.patchAtCalls;

    const plur21A = ConePluralityReader.register(await repo.reader.node(h21OrderA.root, 'task:hot'), 'status');
    const plur21B = ConePluralityReader.register(await repo.reader.node(h21OrderB.root, 'task:hot'), 'status');
    const plur21Scratch = ConePluralityReader.register(await repo.reader.node(h21Scratch.root, 'task:hot'), 'status');

    console.log('SPIKE_1435_EXP8B_PROBE', JSON.stringify({
      twentyWriters: {
        winner: plurScratch?.winner,
        siblingsCount: plurScratch?.siblings.length,
        overflow: plurScratch?.overflow,
        evenThenOddDecoded,
        evenThenOddPatchAt,
        oddThenEvenDecoded,
        oddThenEvenPatchAt,
        scratch20Decoded,
        evenRoot: hEvenThenOdd.root.revision(),
        oddRoot: hOddThenEven.root.revision(),
        scratchRoot: hScratch20.root.revision(),
        physicalMatch: hEvenThenOdd.root.revision() === hScratch20.root.revision()
          && hOddThenEven.root.revision() === hScratch20.root.revision(),
      },
      twentyOnePartialRetirement: {
        winner: plur21Scratch?.winner,
        siblings: plur21Scratch?.siblings.map((item) => item.writer),
        overflow: plur21Scratch?.overflow,
        orderADecoded,
        orderAPatchAt,
        orderBDecoded,
        orderBPatchAt,
        scratch21PatchAt,
        orderARoot: h21OrderA.root.revision(),
        orderBRoot: h21OrderB.root.revision(),
        scratch21Root: h21Scratch.root.revision(),
        physicalMatch: h21OrderA.root.revision() === h21Scratch.root.revision()
          && h21OrderB.root.revision() === h21Scratch.root.revision(),
      },
    }));

    expect(orderAPatchAt).toBe(4);
    expect(orderBPatchAt).toBe(0);
    expect(scratch21PatchAt).toBe(4);
    expect(plur21A).toEqual(plur21Scratch);
    expect(plur21B).toEqual(plur21Scratch);
    expect(plur21Scratch?.overflow).toBe(0);
    expect(plur21Scratch?.siblings.map((item) => item.writer)).toEqual(['w03', 'w02', 'w01', 'w00']);
    expect(h21OrderA.root.revision()).toBe(h21Scratch.root.revision());
    expect(h21OrderB.root.revision()).toBe(h21Scratch.root.revision());
    expect(h21OrderA.revision).toBe(h21Scratch.revision);
    expect(h21OrderB.revision).toBe(h21Scratch.revision);
  }, CASE_TIMEOUT_MS);

  it('Exp 9a: negative dependency / absence proof is blocked until uncovered writer is extended', async () => {
    const repo = await createSpikeRepo();
    await appendPatch(repo, entityAdmissionPatch({ writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:alpha' }));
    await appendPatch(repo, entityAdmissionPatch({ writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:beta' }));

    const f0 = await repo.feed.writerTips(repo.lane);
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });
    expect((await repo.reader.node(h0.root, 'task:ghost')).isAlive()).toBe(false);
    expect(Support.for(h0, f0).blocksAbsenceProof).toBe(false);

    // Dave manifests 'task:ghost'.
    await appendPatch(repo, entityAdmissionPatch({
      writer: 'dave',
      lamport: 2,
      dotCounter: 1,
      subject: 'task:ghost',
      properties: { status: 'manifested' },
    }));
    const f1 = await repo.feed.writerTips(repo.lane);

    const beforeExtend = Support.for(h0, f1);
    expect(beforeExtend.blocksAbsenceProof).toBe(true);
    expect(beforeExtend.supportsCurrentRead).toBe(false);
    expect(beforeExtend.completeness).toBe('incomplete-uncovered-writers');
    expect(beforeExtend.supportsHistoricalReadAt(h0.frontier)).toBe(true);
    expect((await repo.reader.node(h0.root, 'task:ghost')).isAlive()).toBe(false);

    const h1 = await repo.recovery.extendCoverage(h0, f1);
    const afterExtend = Support.for(h1, f1);
    expect(afterExtend.blocksAbsenceProof).toBe(false);
    expect(afterExtend.supportsCurrentRead).toBe(true);
    expect((await repo.reader.node(h1.root, 'task:ghost')).isAlive()).toBe(true);
    expect((await repo.reader.neighbourhood(h1.root, 'task:ghost')).getNodeProps('task:ghost')).toEqual({ status: 'manifested' });
  }, CASE_TIMEOUT_MS);

  it('Exp 9b: wildcard entity scan and entities() inventory block on uncovered writers and converge after extension', async () => {
    const repo = await createSpikeRepo();
    await appendPatch(repo, entityAdmissionPatch({ writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:alpha', properties: { kind: 'a' } }));
    await appendPatch(repo, entityAdmissionPatch({ writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:beta', properties: { kind: 'b' } }));

    const f0 = await repo.feed.writerTips(repo.lane);
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });

    expect(await listAdmittedEntities(repo, h0.basis)).toEqual(['task:alpha', 'task:beta']);
    expect((await foldWildcardSubjects(repo, h0.basis)).subjects).toEqual(['task:alpha', 'task:beta']);

    // Dave creates a 3rd entity.
    await appendPatch(repo, entityAdmissionPatch({ writer: 'dave', lamport: 2, dotCounter: 1, subject: 'task:gamma', properties: { kind: 'c' } }));
    const f1 = await repo.feed.writerTips(repo.lane);

    const beforeExtend = Support.for(h0, f1);
    expect(beforeExtend.blocksEntityScan).toBe(true);
    expect(beforeExtend.supportsCurrentRead).toBe(false);

    const h1 = await repo.recovery.extendCoverage(h0, f1);
    const scratch = await repo.recovery.verifyFrontier({ frontier: f1 });
    const afterExtend = Support.for(h1, f1);
    expect(afterExtend.blocksEntityScan).toBe(false);
    expect(afterExtend.supportsCurrentRead).toBe(true);

    const h1Entities = await listAdmittedEntities(repo, h1.basis);
    const scratchEntities = await listAdmittedEntities(repo, scratch.basis);
    expect(h1Entities).toEqual(['task:alpha', 'task:beta', 'task:gamma']);
    expect(h1Entities).toEqual(scratchEntities);

    const h1Fold = await foldWildcardSubjects(repo, h1.basis);
    const scratchFold = await foldWildcardSubjects(repo, scratch.basis);
    expect(h1Fold.subjects).toEqual(['task:alpha', 'task:beta', 'task:gamma']);
    expect(h1Fold).toEqual(scratchFold);
    expect(h1.root.revision()).toBe(scratch.root.revision());
  }, CASE_TIMEOUT_MS);
});
