import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import DerivedBasisRebuildRequiredError from '../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import SavedOwnedReferenceMark from '../../../../src/domain/services/SavedOwnedReferenceMark.ts';
import EntityInventoryQuestion from '../../../../src/domain/api/EntityInventoryQuestion.ts';
import NodeQuestion from '../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../src/domain/api/ObserverIdentity.ts';
import PageSize from '../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../../src/domain/api/WarpReadGrant.ts';
import HistoricalConeReadExecutor from '../../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../src/domain/services/cone/ConeWriterPosition.ts';
import StoredConeBasis from '../../../../src/domain/services/cone/StoredConeBasis.ts';
import VerifiedDerivationRecord from '../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { buildConeDerivationRef } from '../../../../src/domain/utils/ConeRefLayout.ts';
import { buildCheckpointRef, buildSubstrateVersionRef } from '../../../../src/domain/utils/RefLayout.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../../src/application/RuntimeHostNodeDefaults.ts';
import GitBasisRefPublication from '../../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasRepositoryAdapter from '../../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitConeDerivationPromoter from '../../../../src/infrastructure/adapters/GitConeDerivationPromoter.ts';
import GitConeRecordStoreAdapter from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import { CURRENT_SUBSTRATE_MARKER } from '../../../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type CheckpointStorePort from '../../../../src/ports/CheckpointStorePort.ts';
import type { CheckpointBasis } from '../../../../src/ports/CheckpointStorePort.ts';
import type ConeRecordStorePort from '../../../../src/ports/ConeRecordStorePort.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import coneBasisFixture from '../../../helpers/coneBasisFixture.ts';

const LANE = 'events';
const A1 = '1'.repeat(40);
const A2 = '2'.repeat(40);
const B1 = '3'.repeat(40);
const B2 = '4'.repeat(40);
const ROOT_1 = '5'.repeat(40);
const ROOT_2 = '6'.repeat(40);
const REV_1 = '7'.repeat(40);
const REV_2 = '8'.repeat(40);
const REV_3 = '9'.repeat(40);
const STRAND_ID = 'a'.repeat(64);
const HASH_1 = 'b'.repeat(64);
const HASH_2 = 'c'.repeat(64);

function makeRecord(opts: {
  readonly lane?: string;
  readonly frontier: readonly (readonly [string, string, number])[];
  readonly root?: string;
  readonly ownedReferences?: ConeOwnedReferenceMark;
  readonly revision: string;
  readonly admissionLaw?: string;
  readonly derivationId?: string | null;
}): VerifiedDerivationRecord {
  let frontier = ConeFrontier.empty();
  for (const [writer, sha, lamport] of opts.frontier) {
    frontier = frontier.advanced(writer, new ConeWriterPosition(sha, lamport));
  }
  const lane = opts.lane ?? LANE;
  const derivationId = opts.derivationId ?? null;
  const stored = new StoredConeBasis(
    coneBasisFixture(
      opts.root === undefined ? ConeRoot.empty() : ConeRoot.at(opts.root),
      frontier,
      opts.ownedReferences ?? ConeOwnedReferenceMark.NONE,
    ),
    opts.revision,
  );
  return new VerifiedDerivationRecord({
    lane,
    derivationId,
    derivationRef: derivationId === null ? null : buildConeDerivationRef(lane, derivationId),
    stored,
    admissionLaw: opts.admissionLaw ?? DERIVED_BASIS_ADMISSION_EPOCH,
    derivationLaw: 'cone-record-trie/7',
    predecessorRevision: null,
    patchesValidated: opts.frontier.length,
  });
}

function createPromoterHarness() {
  const refs = new Map<string, string>();
  const coneBases = new Map<string, StoredConeBasis | Error>();
  const checkpointBases = new Map<string, CheckpointBasis | Error>();
  const parents = new Map<string, string>([[A2, A1], [B2, B1]]);
  const aliases = new Map<string, string>();
  const history = {
    readRef: vi.fn(async (ref: string) => refs.get(ref) ?? null),
    isAncestor: vi.fn(async (anc: string, desc: string) => {
      let cur: string | undefined = desc;
      while (cur !== undefined) {
        if (cur === anc) { return true; }
        cur = parents.get(cur);
      }
      return false;
    }),
    getNodeInfo: vi.fn(async (sha: string) => ({
      sha: aliases.get(sha) ?? sha,
      message: '',
      author: '',
      date: '',
      parents: [],
    })),
  };
  const store: Pick<ConeRecordStorePort, 'readBasisAt'> = {
    readBasisAt: vi.fn(async (_head, rev: string) => {
      const entry = coneBases.get(rev);
      if (entry instanceof Error) { throw entry; }
      if (entry === undefined) { throw new Error(`unexpected rev ${rev}`); }
      return entry;
    }),
  };
  const checkpoints: Pick<CheckpointStorePort, 'loadBasis'> = {
    loadBasis: vi.fn(async (sha: string) => {
      const entry = checkpointBases.get(sha);
      if (entry instanceof Error) { throw entry; }
      if (entry === undefined) { throw new Error(`unexpected checkpoint ${sha}`); }
      return entry;
    }),
  };
  const published: Array<{ readonly ref: string; readonly previous: string | null; readonly verified: string; readonly archive: string }> = [];
  const publication: Pick<GitBasisRefPublication, 'publish'> = {
    publish: vi.fn(async (replacements) => {
      for (const item of replacements) {
        published.push(item);
        if (item.previous !== null) { refs.set(item.archive, item.previous); }
        refs.set(item.ref, item.verified);
      }
    }),
  };
  const promoter = new GitConeDerivationPromoter({ history, store, checkpoints, publication });
  return { refs, coneBases, checkpointBases, aliases, history, checkpoints, published, promoter };
}

describe('GitConeDerivationPromoter (strict partial-order dominance)', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('enforces admission law, lane match, absence, pre-epoch override, dominance, root divergence, and non-regression for cone and strand heads', async () => {
    const { refs, coneBases, published, promoter } = createPromoterHarness();
    const laneHead = ConeBasisHead.forLane(LANE);
    const strandHead = ConeBasisHead.forStrand(LANE, STRAND_ID);

    const wrongLane = makeRecord({ lane: 'other', frontier: [['alice', A1, 1]], revision: REV_1 });
    await expect(promoter.promoteConeHead(laneHead, wrongLane)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    const unverifiedAnchored = makeRecord({
      frontier: [['alice', A1, 1]], revision: REV_1, admissionLaw: 'legacy-unverified/0', derivationId: 'd-old',
    });
    const unverifiedRaw = makeRecord({ frontier: [['alice', A1, 1]], revision: REV_1, admissionLaw: 'legacy-unverified/0' });
    await expect(promoter.promoteConeHead(laneHead, unverifiedAnchored)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    await expect(promoter.promoteConeHead(laneHead, unverifiedRaw)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });

    // 1. Absent head -> promotes directly.
    const d1 = makeRecord({ frontier: [['alice', A1, 1]], root: ROOT_1, revision: REV_1 });
    coneBases.set(REV_1, d1.stored);
    expect(await promoter.promoteConeHead(laneHead, d1)).toEqual({ status: 'promoted', revision: REV_1, archived: null });

    // 2. Identical frontier with matching root -> already-current (zero ref churn).
    expect(await promoter.promoteConeHead(laneHead, d1)).toEqual({ status: 'already-current', revision: REV_1 });
    expect(published).toHaveLength(1);

    // 3. Identical frontier with mismatched root (non-empty vs non-empty, empty vs non-empty) or ownedReferences -> E_DERIVATION_ROOT_DIVERGENCE.
    const divergedRoot = makeRecord({ frontier: [['alice', A1, 1]], root: ROOT_2, revision: REV_2 });
    await expect(promoter.promoteConeHead(laneHead, divergedRoot)).rejects.toMatchObject({ code: 'E_DERIVATION_ROOT_DIVERGENCE' });
    const emptyDivergedRoot = makeRecord({ frontier: [['alice', A1, 1]], revision: REV_2 });
    await expect(promoter.promoteConeHead(laneHead, emptyDivergedRoot)).rejects.toMatchObject({ code: 'E_DERIVATION_ROOT_DIVERGENCE' });
    const ownedDiverged = makeRecord({
      frontier: [['alice', A1, 1]],
      root: ROOT_1,
      ownedReferences: ConeOwnedReferenceMark.HELD,
      revision: REV_2,
    });
    await expect(promoter.promoteConeHead(laneHead, ownedDiverged)).rejects.toMatchObject({ code: 'E_DERIVATION_ROOT_DIVERGENCE' });

    // 4. Strictly dominating candidate (H > H_current) -> archives previous and promotes.
    const d2 = makeRecord({ frontier: [['alice', A2, 2], ['bob', B1, 1]], root: ROOT_2, revision: REV_2 });
    coneBases.set(REV_2, d2.stored);
    expect(await promoter.promoteConeHead(laneHead, d2)).toEqual({ status: 'promoted', revision: REV_2, archived: REV_1 });
    expect(refs.get(`refs/warp-local/${LANE}/basis-archive/cone/head/${REV_1}`)).toBe(REV_1);

    // 5. Dominated candidate (H < H_current) -> refused-dominated without mutating head.
    expect(await promoter.promoteConeHead(laneHead, d1)).toEqual({
      status: 'refused-dominated', currentRevision: REV_2, relation: 'strictly-dominated',
    });
    expect(refs.get(laneHead.ref())).toBe(REV_2);

    // 6. Incomparable candidate (H || H_current) -> refused-incomparable without mutating head.
    const incomparable = makeRecord({ frontier: [['alice', A1, 1], ['bob', B2, 2]], root: ROOT_1, revision: REV_3 });
    expect(await promoter.promoteConeHead(laneHead, incomparable)).toEqual({
      status: 'refused-incomparable', currentRevision: REV_2, relation: 'incomparable',
    });
    expect(refs.get(laneHead.ref())).toBe(REV_2);

    // 7. Pre-epoch existing strand head -> archives and promotes; non-epoch error propagates.
    refs.set(strandHead.ref(), REV_1);
    coneBases.set(REV_1, new DerivedBasisRebuildRequiredError(strandHead.ref()));
    expect(await promoter.promoteConeHead(strandHead, d2)).toEqual({ status: 'promoted', revision: REV_2, archived: REV_1 });
    expect(refs.get(`refs/warp-local/${LANE}/basis-archive/cone/strands/${STRAND_ID}/head/${REV_1}`)).toBe(REV_1);

    const ioError = new PersistenceError('corrupt', PersistenceError.E_REF_IO);
    coneBases.set(REV_2, ioError);
    await expect(promoter.promoteConeHead(strandHead, d2)).rejects.toBe(ioError);
  });

  it('enforces candidate verification, dominance, root divergence, pre-epoch override, and non-regression for checkpoints/head', async () => {
    const { refs, checkpointBases, aliases, checkpoints, published, promoter } = createPromoterHarness();
    const headRef = buildCheckpointRef(LANE);
    const REV_4 = 'd'.repeat(40);
    const REV_5 = 'e'.repeat(40);
    const REV_6 = 'f'.repeat(40);
    const REV_7 = '0'.repeat(40);
    const basisOf = (
      checkpointSha: string,
      frontier: Map<string, string>,
      stateHash: string,
      ownedReferences: SavedOwnedReferenceMark = SavedOwnedReferenceMark.NONE,
    ): CheckpointBasis => ({
      checkpointSha,
      schema: 5,
      stateHash,
      frontier,
      indexShardHandles: {},
      indexRoot: null,
      propertyRoot: null,
      ownedReferences,
    });

    // Unverified pre-epoch candidate checkpoint is refused before reading or mutating checkpoints/head.
    checkpointBases.set(REV_7, new DerivedBasisRebuildRequiredError(REV_7));
    await expect(promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_7 }))
      .rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });

    // Absent head -> resolves candidate alias once to canonical commit OID before loadBasis & publish.
    const BRANCH_ALIAS = 'a'.repeat(40);
    aliases.set(BRANCH_ALIAS, REV_1);
    checkpointBases.set(REV_1, basisOf(REV_1, new Map([['alice', A1]]), HASH_1));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: BRANCH_ALIAS }))
      .toEqual({ status: 'promoted', revision: REV_1, archived: null });
    expect(checkpoints.loadBasis).toHaveBeenCalledWith(REV_1, LANE);
    expect(published[published.length - 1]?.verified).toBe(REV_1);

    // Pre-epoch existing checkpoint -> overrides and archives.
    checkpointBases.set(REV_1, new DerivedBasisRebuildRequiredError(REV_1));
    checkpointBases.set(REV_2, basisOf(REV_2, new Map([['alice', A1], ['bob', B1]]), HASH_1));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_2 }))
      .toEqual({ status: 'promoted', revision: REV_2, archived: REV_1 });

    // Identical frontier matching hash & ownedReferences -> already-current; mismatched hash or ownedReferences -> E_DERIVATION_ROOT_DIVERGENCE.
    checkpointBases.set(REV_3, basisOf(REV_3, new Map([['alice', A1], ['bob', B1]]), HASH_1));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_3 }))
      .toEqual({ status: 'already-current', revision: REV_2 });
    checkpointBases.set(REV_4, basisOf(REV_4, new Map([['alice', A1], ['bob', B1]]), HASH_2));
    await expect(promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_4 }))
      .rejects.toMatchObject({ code: 'E_DERIVATION_ROOT_DIVERGENCE' });
    checkpointBases.set(REV_5, basisOf(REV_5, new Map([['alice', A1], ['bob', B1]]), HASH_1, SavedOwnedReferenceMark.HELD));
    await expect(promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_5 }))
      .rejects.toMatchObject({ code: 'E_DERIVATION_ROOT_DIVERGENCE' });

    // Dominated and incomparable checkpoints -> refused without moving head.
    checkpointBases.set(REV_3, basisOf(REV_3, new Map([['alice', A1]]), HASH_1));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_3 }))
      .toEqual({ status: 'refused-dominated', currentRevision: REV_2, relation: 'strictly-dominated' });
    checkpointBases.set(REV_4, basisOf(REV_4, new Map([['alice', A2]]), HASH_2));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_4 }))
      .toEqual({ status: 'refused-incomparable', currentRevision: REV_2, relation: 'incomparable' });

    // Strictly dominating checkpoint -> archives and promotes.
    checkpointBases.set(REV_6, basisOf(REV_6, new Map([['alice', A2], ['bob', B1]]), HASH_2));
    expect(await promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_6 }))
      .toEqual({ status: 'promoted', revision: REV_6, archived: REV_2 });
    expect(refs.get(headRef)).toBe(REV_6);

    // Non-epoch loadBasis errors on existing head propagate.
    const ioError = new PersistenceError('io fail', PersistenceError.E_REF_IO);
    checkpointBases.set(REV_6, ioError);
    await expect(promoter.promoteCheckpoint({ graph: LANE, checkpointSha: REV_2 }))
      .rejects.toBe(ioError);
  });

  it('anchors and reads immutable derivations on GitConeRecordStoreAdapter and wires createConeDerivationServices', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warp-slice1-unit-'));
    dirs.push(dir);
    execFileSync('git', ['init', '-q', dir], { timeout: 10_000 });
    const plumbing = await Plumbing.createDefault({ cwd: dir });
    const ports = getDefaultRuntimeHostNodePorts();
    const history = new GitTimelineHistoryAdapter({ plumbing });
    const markerBlob = await history.writeBlob(CURRENT_SUBSTRATE_MARKER);
    await history.updateRef(buildSubstrateVersionRef(LANE), markerBlob);
    const repo = new GitCasRepositoryAdapter({ plumbing, history, clock: ports.clock });
    try {
      const services = await repo.createConeDerivationServices({
        timelineName: LANE,
        codec: defaultCodec,
        crypto: new NodeCryptoAdapter(),
        commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
        random: ports.random,
      });

      expect(await services.store.readDerivation(LANE, 'd1')).toBeNull();
      const derived = await services.derivation.verifyFrontier({ frontier: new Map(), derivationId: 'd1' });
      expect(derived).toBeInstanceOf(VerifiedDerivationRecord);
      if (!(derived instanceof VerifiedDerivationRecord)) { throw new Error('expected VerifiedDerivationRecord'); }

      const readBack = await services.store.readDerivation(LANE, 'd1');
      expect(readBack?.revision).toBe(derived.revision);

      // Historical resolver and reader wired by createConeDerivationServices resolve d1 in O(1).
      expect((await services.historicalBasis.fromDerivationId('d1')).revision).toBe(derived.revision);
      const historicalReader = services.openHistoricalReader({
        authorizeRead: async () => new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 4, bytes: 4096, work: 4 }) }),
      });
      expect(historicalReader).toBeInstanceOf(HistoricalConeReadExecutor);
      const histObs = await historicalReader.read({
        target: { kind: 'derivation', derivationId: 'd1' },
        observer: ObserverIdentity.of('person', 'reader'),
        purpose: Purpose.of('tasks', 'display', 1),
        budget: null,
        question: new NodeQuestion('absent'),
      });
      expect(await histObs.receipt).toMatchObject({ status: 'completed', records: 1 });

      const withCustody = await repo.createConeDerivationServices({
        timelineName: LANE,
        codec: defaultCodec,
        crypto: new NodeCryptoAdapter(),
        commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
        random: ports.random,
        custody: { resolve: async () => { throw new Error('unused'); } },
      });
      expect((await withCustody.historicalBasis.fromDerivationId('d1')).revision).toBe(derived.revision);

      // R-5: openHistoricalReader forwards optional createId and openContent into HistoricalConeReadExecutor.
      const configuredReader = withCustody.openHistoricalReader(
        { authorizeRead: async () => new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 4, bytes: 4096, work: 4 }) }) },
        {
          createId: (ns, parts) => Promise.resolve([ns, ...parts].join(':')),
          openContent: () => { throw new Error('unused content'); },
        },
      );
      const invObs = await configuredReader.read({
        target: { kind: 'derivation', derivationId: 'd1' },
        observer: ObserverIdentity.of('person', 'reader'),
        purpose: Purpose.of('tasks', 'display', 1),
        budget: null,
        question: new EntityInventoryQuestion(PageSize.of(2)),
      });
      expect(await invObs.receipt).toMatchObject({ status: 'completed', records: 0 });

      // Anchoring identical revision is idempotent; anchoring a different revision fails with E_DERIVATION_REF_EXISTS.
      expect(await services.store.anchorDerivation(LANE, 'd1', derived.stored)).toBe(buildConeDerivationRef(LANE, 'd1'));
      const otherBasis = new ConeBasis({
        root: ConeRoot.empty(),
        frontier: ConeFrontier.empty().advanced('alice', new ConeWriterPosition(A1, 1)),
        witness: ConeBasisWitness.empty(),
      });
      const otherStored = await services.store.storeBasis(otherBasis);
      await expect(services.store.anchorDerivation(LANE, 'd1', otherStored)).rejects.toMatchObject({
        code: 'E_DERIVATION_REF_EXISTS',
      });

      // Concurrent CAS race losing to a different revision throws E_DERIVATION_REF_EXISTS;
      // losing to the identical revision succeeds idempotently.
      const racedRef = buildConeDerivationRef(LANE, 'd2');
      const racedSameRef = buildConeDerivationRef(LANE, 'd3');
      const memHistory = new InMemoryGraphAdapter();
      const origReadRef = memHistory.readRef.bind(memHistory);
      let diffReads = 0;
      let sameReads = 0;
      vi.spyOn(memHistory, 'readRef').mockImplementation(async (ref) => {
        if (ref === racedRef) {
          diffReads += 1;
          return diffReads === 1 ? null : REV_2;
        }
        if (ref === racedSameRef) {
          sameReads += 1;
          return sameReads === 1 ? null : derived.stored.revision;
        }
        return await origReadRef(ref);
      });
      vi.spyOn(memHistory, 'compareAndSwapRef')
        .mockRejectedValueOnce(new Error('race-diff'))
        .mockRejectedValueOnce(new Error('race-same'));
      const raceStore = new GitConeRecordStoreAdapter({
        history: {
          plumbing,
          readBlob: async (oid) => await memHistory.readBlob(oid),
          readTreeObjectEntries: async (oid) => await memHistory.readTreeObjectEntries(oid),
          readRef: async (ref) => await memHistory.readRef(ref),
          compareAndSwapRef: async (ref, n, e) => await memHistory.compareAndSwapRef(ref, n, e),
          deleteRef: async (ref) => await memHistory.deleteRef(ref),
        },
        codec: defaultCodec,
        random: ports.random,
      });
      await expect(raceStore.anchorDerivation(LANE, 'd2', derived.stored)).rejects.toMatchObject({
        code: 'E_DERIVATION_REF_EXISTS',
      });
      expect(await raceStore.anchorDerivation(LANE, 'd3', derived.stored)).toBe(racedSameRef);
    } finally {
      await repo.close();
      await history.close();
    }
  });
});
