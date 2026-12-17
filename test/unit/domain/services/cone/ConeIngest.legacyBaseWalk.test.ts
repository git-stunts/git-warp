import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import type ConeBasisWitness from '../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import { DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES } from '../../../../../src/domain/services/cone/recovery/AcquisitionAndExtensionGuard.ts';
import MeteredConePatchFeed from '../../../../../src/domain/services/cone/recovery/MeteredConePatchFeed.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import ConeWitnessCborCodec from '../../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);
const CODEC = new ConeWitnessCborCodec(new CborCodec());
/** More base patches than the 256-entry default walk budget of a guarded read. */
const BASE_PATCHES = DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES + 44;

function sha(prefix: string, n: number): string {
  return `${prefix}${n.toString(16).padStart(39, '0')}`;
}

/** Writer `walt`: one add at Lamport 1 (clock 1), then property-only patches up to Lamport `BASE_PATCHES`. */
function waltChain(): PatchEntry[] {
  const chain = [new PatchEntry({
    sha: sha('a', 1),
    patch: new Patch({ writer: 'walt', lamport: 1, context: { walt: 1 }, ops: [new NodeAdd('w1', new Dot('walt', 1))] }),
  })];
  for (let lamport = 2; lamport <= BASE_PATCHES; lamport += 1) {
    chain.push(new PatchEntry({
      sha: sha('a', lamport),
      patch: new Patch({ writer: 'walt', lamport, context: {}, ops: [new NodePropSet('w1', 'k', lamport)] }),
    }));
  }
  return chain;
}

/** A legacy patch (no observedFrontier) from `amy` whose context names `walt` at `counter`. */
function amyPatch(counter: number): PatchEntry {
  return new PatchEntry({
    sha: sha('b', counter),
    patch: new Patch({
      writer: 'amy', lamport: BASE_PATCHES + 1, context: { walt: counter, amy: 1 }, ops: [new NodeAdd('m1', new Dot('amy', 1))],
    }),
  });
}

function append(feed: MemoryConeFeed, items: readonly PatchEntry[]): void {
  for (const item of items) {
    const chain = feed.chains.get(item.patch.writer) ?? [];
    chain.push(item);
    feed.chains.set(item.patch.writer, chain);
  }
}

async function genesisWitness(feed: MemoryConeFeed): Promise<ConeBasisWitness> {
  const verified = await new FrontierDerivationService({ lane: LANE, store: new InMemoryConeRecordStore(), feed })
    .verifyWitnessedFrontier({ frontier: await feed.writerTips(LANE) });
  if (verified instanceof ConeObstruction || verified.derivation.basis.witness === null) {
    throw new TypeError('genesis verification did not produce a witness');
  }
  return verified.derivation.basis.witness;
}

async function headWitness(store: InMemoryConeRecordStore): Promise<ConeBasisWitness> {
  const head = await store.readBasis(HEAD);
  if (head === null || head.basis.witness === null) {
    throw new TypeError('cone head has no witness');
  }
  return head.basis.witness;
}

/** Ingests `walt` as the stored base, then advances over the legacy patch; returns the head and genesis witnesses. */
async function advanceOverStoredBase(counter: number): Promise<Readonly<{ head: ConeBasisWitness; genesis: ConeBasisWitness }>> {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
  append(feed, waltChain());
  expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
  const amy = amyPatch(counter);
  append(feed, [amy]);
  expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
  expect((await store.readBasis(HEAD))?.basis.frontier.position('amy')?.sha).toBe(amy.sha);
  return { head: await headWitness(store), genesis: await genesisWitness(feed) };
}

function requirements(witness: ConeBasisWitness): string[] {
  return witness.unsatisfiedDotRequirements.map((req) => `${req.patchWriter}>${req.writer}:${String(req.required)}/${req.clockKind}`);
}

describe('ConeIngest advances over a legacy watermark deep in a stored base writer (#1501, Baker Street F-1)', () => {
  it('reaches the genesis witness when the matching Lamport is more than 256 patches behind the base tip', async () => {
    const { head, genesis } = await advanceOverStoredBase(10);
    expect(requirements(genesis)).toEqual([]);
    expect(head.equals(genesis)).toBe(true);
    expect(new Uint8Array(CODEC.encode(head))).toEqual(new Uint8Array(CODEC.encode(genesis)));
  });

  it('records the genesis requirement when no Lamport of the base writer matches', async () => {
    const { head, genesis } = await advanceOverStoredBase(5000);
    expect(requirements(genesis)).toEqual(['amy>walt:5000/legacy-watermark']);
    expect(head.equals(genesis)).toBe(true);
    expect(new Uint8Array(CODEC.encode(head))).toEqual(new Uint8Array(CODEC.encode(genesis)));
  });
});

describe('ConeIngest legacy base walk under a metered feed (#1501, Baker Street F-1)', () => {
  it('stays inside the read budget of the feed it is given, and completes without one', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    append(feed, waltChain());
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    append(feed, [amyPatch(10)]);

    const metered = new MeteredConePatchFeed(feed, { maxPatchDecodes: 50 });
    await expect(ingest.advance(metered)).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect((await store.readBasis(HEAD))?.basis.frontier.position('amy')).toBeNull();

    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    expect((await headWitness(store)).equals(await genesisWitness(feed))).toBe(true);
  });
});
