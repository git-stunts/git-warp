import MintId from '../../domain/crdt/MintId.ts';
import StrandError from '../../domain/errors/StrandError.ts';
import ConeLaneBasis from '../../domain/services/cone/ConeLaneBasis.ts';
import { parseStrandBlob } from '../../domain/utils/parseStrandBlob.ts';
import type ConePatchFeedPort from '../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../ports/ConeRecordStorePort.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import type { ConeFeedHistory } from './GitConePatchFeedAdapter.ts';
import GitStrandConeTips from './GitStrandConeTips.ts';

/** Opens the stored strand's pinned parent frontier and its own overlay cone. */
export default async function openGitStrandReadBasis(fields: {
  readonly graph: string;
  readonly strandId: string;
  readonly descriptors: StrandStorePort;
  readonly history: Pick<ConeFeedHistory, 'readRefTargets'>;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
}): Promise<ConeLaneBasis> {
  const { graph, strandId, descriptors, history, store, feed } = fields;
  const readDescriptor = async () => {
    const bytes = await descriptors.readDescriptor(graph, strandId);
    if (bytes === null) {
      throw new StrandError('The issued strand is unavailable', { code: 'E_STRAND_NOT_FOUND' });
    }
    return readStrandBasisDescriptor(bytes, graph, strandId);
  };
  const descriptor = await readDescriptor();
  const baseFrontier = new Map(Object.entries(descriptor.baseObservation.frontier));
  const base = ConeLaneBasis.ofStrandBase({ lane: graph, strandId, baseFrontier, store, feed });
  const tips = new GitStrandConeTips({
    graph, strandId, history,
    readPinnedTips: async () => pinnedStrandTips(await readDescriptor()),
  });
  return ConeLaneBasis.ofStrand({ strandId, tips, base, store, feed });
}

export function readStrandBasisDescriptor(bytes: Uint8Array, graph: string, strandId: string): ReturnType<typeof parseStrandBlob> {
  const descriptor = parseStrandBlob(bytes, 'strand read basis');
  if (descriptor.graphName !== graph || descriptor.genesis.lane !== graph || descriptor.strandId !== strandId) {
    throw new StrandError('The stored strand does not match the issued identity', { code: 'E_STRAND_CORRUPT' });
  }
  if (descriptor.baseObservation.lamportCeiling !== null) {
    throw new StrandError('The stored strand has a clipped parent frontier', { code: 'E_STRAND_CONE_CEILING' });
  }
  return descriptor;
}

export function pinnedStrandTips(descriptor: ReturnType<typeof parseStrandBlob>): ReadonlyMap<string, string> {
  const pinned = new Map(Object.entries(descriptor.baseObservation.frontier));
  for (const overlay of descriptor.braid?.readOverlays ?? []) {
    const mint = MintId.decode(overlay.overlayId);
    if (mint.strandId !== overlay.strandId) {
      throw new StrandError('The braid pin names another strand', { code: 'E_STRAND_CORRUPT' });
    }
    if (overlay.headPatchSha !== null) { pinned.set(overlay.overlayId, overlay.headPatchSha); }
  }
  return pinned;
}
