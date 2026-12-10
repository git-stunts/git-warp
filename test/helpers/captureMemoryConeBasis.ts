import CapturedConeBasis from '../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../src/domain/services/cone/ConeBasisHead.ts';
import NodeCryptoAdapter from '../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import type InMemoryConeRecordStore from './InMemoryConeRecordStore.ts';
import type MemoryConeFeed from './MemoryConeFeed.ts';

export async function captureMemoryConeBasis(graph: string, store: InMemoryConeRecordStore, feed: MemoryConeFeed): Promise<CapturedConeBasis> {
  const seed = await store.readBasis(ConeBasisHead.forLane(graph));
  return await CapturedConeBasis.of(new NodeCryptoAdapter(), graph, { seedRevision: seed?.revision ?? null, tips: await feed.writerTips(graph) });
}
