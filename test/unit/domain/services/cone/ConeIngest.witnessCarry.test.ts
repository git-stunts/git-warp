import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import type ConeBasisWitness from '../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import ObservedWriteFrontier from '../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import ConeWitnessCborCodec from '../../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);
const CODEC = new ConeWitnessCborCodec(new CborCodec());
const UNKNOWN_ALICE_HEAD = 'f'.repeat(40);

function entry(sha: string, patch: Patch): PatchEntry {
  return new PatchEntry({ sha: sha.repeat(40), patch });
}

function append(feed: MemoryConeFeed, item: PatchEntry): void {
  const chain = feed.chains.get(item.patch.writer) ?? [];
  chain.push(item);
  feed.chains.set(item.patch.writer, chain);
}

/** The `[0..H]` genesis witness of everything the feed holds. */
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

async function expectHeadEqualsGenesis(store: InMemoryConeRecordStore, feed: MemoryConeFeed): Promise<ConeBasisWitness> {
  const expected = await genesisWitness(feed);
  const actual = await headWitness(store);
  expect(actual.equals(expected)).toBe(true);
  expect(new Uint8Array(CODEC.encode(actual))).toEqual(new Uint8Array(CODEC.encode(expected)));
  return actual;
}

describe('ConeIngest carries the persisted witness across advances (#1501, Baker Street F-2)', () => {
  it('keeps a pending claim and pending requirements, and resolves a legacy watermark, to equal the genesis witness after each advance', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });

    // Advance 1. alice mints alice:1, then writes property-only patches at Lamports 5 and 9.
    // bob removes the never-minted alice:2 (floating tombstone). carol observes alice at
    // counter 7 and Lamport 12, which the history never reaches.
    append(feed, entry('1', new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] })));
    append(feed, entry('2', new Patch({ writer: 'alice', lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'v1')] })));
    append(feed, entry('3', new Patch({ writer: 'alice', lamport: 9, context: {}, ops: [new NodePropSet('n1', 'k', 'v2')] })));
    append(feed, entry('4', new Patch({ writer: 'bob', lamport: 2, context: { bob: 1 }, ops: [new NodeRemove('n1', ['alice:2'])] })));
    append(feed, entry('5', new Patch({
      writer: 'carol', lamport: 13, context: { alice: 7, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))],
      observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('alice', UNKNOWN_ALICE_HEAD, 12)]),
    })));
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const first = await expectHeadEqualsGenesis(store, feed);
    expect(first.unresolvedDotClaims.map((claim) => `${claim.patchWriter}>${claim.writer}:${String(claim.counter)}`)).toEqual(['bob>alice:2']);
    expect(first.unsatisfiedDotRequirements.map((req) => `${req.patchWriter}>${req.writer}:${String(req.required)}/${req.clockKind}`))
      .toEqual(['carol>alice:7/dot']);
    expect(first.unsatisfiedLamportRequirements.map((req) => `${req.patchWriter}>${req.writer}@${String(req.required)}`))
      .toEqual(['carol>alice@12']);

    // Advance 2. A benign patch from a new writer; nothing pending may be dropped or resolved.
    append(feed, entry('6', new Patch({
      writer: 'dave', lamport: 14, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))],
      observedFrontier: new ObservedWriteFrontier(LANE, []),
    })));
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const second = await expectHeadEqualsGenesis(store, feed);
    expect(second.witnessedClockCounters.get('alice')).toBe(1);
    expect(second.unresolvedDotClaims).toEqual(first.unresolvedDotClaims);
    expect(second.unsatisfiedDotRequirements).toEqual(first.unsatisfiedDotRequirements);
    expect(second.unsatisfiedLamportRequirements).toEqual(first.unsatisfiedLamportRequirements);

    // Advance 3. A legacy patch (no observedFrontier) names alice at 5: above her witnessed
    // clock, and equal to an interior Lamport of her stored chain. Only base inspection
    // satisfies it, so it must not join the pending requirements.
    append(feed, entry('7', new Patch({ writer: 'erin', lamport: 15, context: { alice: 5, erin: 1 }, ops: [new NodeAdd('e1', new Dot('erin', 1))] })));
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const third = await expectHeadEqualsGenesis(store, feed);
    expect(third.unresolvedDotClaims).toEqual(first.unresolvedDotClaims);
    expect(third.unsatisfiedDotRequirements).toEqual(first.unsatisfiedDotRequirements);
    expect(third.unsatisfiedLamportRequirements).toEqual(first.unsatisfiedLamportRequirements);
  });
});
