import MintId from '../../domain/crdt/MintId.ts';
import SelectionDirectoryLayout from '../../domain/retained/SelectionDirectoryLayout.ts';
import StrandError from '../../domain/errors/StrandError.ts';
import StrandConeScope from '../../domain/services/cone/StrandConeScope.ts';
import ConeLaneBasis from '../../domain/services/cone/ConeLaneBasis.ts';
import type ReferenceAdmissionPolicy from '../../domain/services/ReferenceAdmissionPolicy.ts';
import { parseStrandBlob } from '../../domain/utils/parseStrandBlob.ts';
import type ConePatchFeedPort from '../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../ports/ConeRecordStorePort.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import type { ConeFeedHistory } from './GitConePatchFeedAdapter.ts';
import GitStrandConeTips from './GitStrandConeTips.ts';

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Opens the stored strand's pinned parent frontier and its own overlay cone. */
export default function openGitStrandReadBasis(fields: {
  readonly graph: string;
  readonly strandId: string;
  readonly descriptors: StrandStorePort;
  readonly history: Pick<ConeFeedHistory, 'readRefTargets'>;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly directory?: SelectionDirectoryLayout;
  /** The owned-reference policy that the folds of the strand cone and of its base run (#1313). */
  readonly admission: ReferenceAdmissionPolicy;
}): ConeLaneBasis {
  const { graph, strandId, descriptors, history, store, feed, admission } = fields;
  const directory = fields.directory ?? SelectionDirectoryLayout.CURRENT;
  const snapshot = descriptorSnapshot(descriptors, graph, strandId);
  const base = {
    advance: async (meteredFeed?: ConePatchFeedPort) => {
      const baseFrontier = baseFrontierOf(await snapshot());
      return await ConeLaneBasis.ofStrandBase({
        lane: graph, strandId, baseFrontier, store, feed, directory, admission,
      }).advance(meteredFeed);
    },
  };
  const tips = new GitStrandConeTips({
    graph, strandId, history,
    readPinnedTips: async () => pinnedStrandTips(await snapshot()),
  });
  return new ConeLaneBasis({ store, feed, directory, admission, scope: new StrandConeScope({ lane: graph, strandId, tips, base }) });
}

function descriptorSnapshot(descriptors: StrandStorePort, graph: string, strandId: string) {
  const read = async () => {
    const bytes = await descriptors.readDescriptor(graph, strandId);
    if (bytes === null) {
      throw new StrandError('The issued strand is unavailable', { code: StrandError.E_STRAND_NOT_FOUND });
    }
    return readStrandBasisDescriptor(bytes, graph, strandId);
  };
  let descriptor: ReturnType<typeof read> | undefined;
  return () => {
    descriptor ??= read();
    return descriptor;
  };
}

export function readStrandBasisDescriptor(bytes: Uint8Array, graph: string, strandId: string): ReturnType<typeof parseStrandBlob> {
  const descriptor = parseStrandBlob(bytes, 'strand read basis');
  // The same code as the strand lookup: a well-formed descriptor of another graph is not corrupt (#1403).
  if (descriptor.graphName !== graph) {
    throw new StrandError('The stored strand belongs to another graph', {
      code: StrandError.E_STRAND_GRAPH_MISMATCH,
      context: { graphName: graph, strandId, descriptorGraphName: descriptor.graphName },
    });
  }
  if (descriptor.genesis.lane !== graph || descriptor.strandId !== strandId) {
    throw new StrandError('The stored strand does not match the issued identity', { code: StrandError.E_STRAND_CORRUPT });
  }
  if (descriptor.baseObservation.lamportCeiling !== null) {
    throw new StrandError('The stored strand has a clipped parent frontier', { code: StrandError.E_STRAND_CONE_CEILING });
  }
  return descriptor;
}

export function pinnedStrandTips(descriptor: ReturnType<typeof parseStrandBlob>): ReadonlyMap<string, string> {
  const pinned = baseFrontierOf(descriptor);
  for (const overlay of descriptor.braid?.readOverlays ?? []) {
    requireValidBraidOverlay(overlay, descriptor.strandId);
    if (overlay.headPatchSha !== null) { pinned.set(overlay.overlayId, overlay.headPatchSha); }
  }
  return pinned;
}

function baseFrontierOf(descriptor: ReturnType<typeof parseStrandBlob>): Map<string, string> {
  const frontier = new Map<string, string>();
  for (const [writerId, tipSha] of Object.entries(descriptor.baseObservation.frontier)) {
    if (!MintId.isSpelling(writerId) || !MintId.decode(writerId).isRoot || !OBJECT_ID.test(tipSha)) {
      throw new StrandError('The stored strand has an invalid parent frontier entry', { code: StrandError.E_STRAND_CORRUPT });
    }
    frontier.set(writerId, tipSha);
  }
  return frontier;
}

function requireValidBraidOverlay(
  overlay: { readonly strandId: string; readonly overlayId: string; readonly headPatchSha: string | null },
  ownerStrandId: string,
): void {
  if (overlay.strandId === ownerStrandId) {
    throw new StrandError('The braid pin names the strand itself', { code: StrandError.E_STRAND_CORRUPT });
  }
  requireMatchingMint(overlay.overlayId, overlay.strandId);
  requireValidPatchSha(overlay.headPatchSha);
}

function requireMatchingMint(overlayId: string, strandId: string): void {
  if (!MintId.isSpelling(overlayId)) {
    throw new StrandError('The braid pin has an invalid mint id', { code: StrandError.E_STRAND_CORRUPT });
  }
  if (MintId.decode(overlayId).strandId !== strandId) {
    throw new StrandError('The braid pin names another strand', { code: StrandError.E_STRAND_CORRUPT });
  }
}

function requireValidPatchSha(headPatchSha: string | null): void {
  if (headPatchSha !== null && (typeof headPatchSha !== 'string' || !OBJECT_ID.test(headPatchSha))) {
    throw new StrandError('The braid pin needs a full Git object identity or null', { code: StrandError.E_STRAND_CORRUPT });
  }
}
