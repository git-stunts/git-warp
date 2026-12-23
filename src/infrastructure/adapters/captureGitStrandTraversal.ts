import MintId from '../../domain/crdt/MintId.ts';
import StrandError from '../../domain/errors/StrandError.ts';
import CapturedConeBasis from '../../domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../domain/services/cone/ConeBasisHead.ts';
import StrandTraversalCapture from '../../domain/services/cone/StrandTraversalCapture.ts';
import { buildStrandPrefix, buildStrandRef, buildStrandWritersPrefix } from '../../domain/utils/RefLayout.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type { ConeFeedHistory } from './GitConePatchFeedAdapter.ts';
import { requireStrandWriterId } from './GitStrandConeTips.ts';
import { pinnedStrandTips, readStrandBasisDescriptor } from './GitStrandReadBasis.ts';

/** Captures ref metadata before authorization. The grant unlocks only the captured descriptor revision. */
export default async function captureGitStrandTraversal(fields: {
  readonly graph: string;
  readonly strandId: string;
  readonly history: Pick<ConeFeedHistory, 'readRefTargets'> & { readRef(ref: string): Promise<string | null> };
  readonly crypto: CryptoPort;
  readonly openCone: () => Promise<{ readonly descriptors: Pick<StrandStorePort, 'readDescriptorRevision'> }>;
}): Promise<StrandTraversalCapture> {
  const { graph, strandId, history, crypto, openCone } = fields;
  const seedRevision = await history.readRef(ConeBasisHead.forStrand(graph, strandId).ref());
  const refs = await history.readRefTargets(buildStrandPrefix(graph, strandId));
  const descriptorRef = buildStrandRef(graph, strandId);
  const revision = refs.get(descriptorRef);
  if (revision === undefined) { throw new StrandError('The issued strand is unavailable', { code: StrandError.E_STRAND_NOT_FOUND }); }
  const owned = collectOwnedStrandWriters({ graph, strandId, refs });
  const metadata = await CapturedConeBasis.of(crypto, graph, {
    seedRevision, tips: new Map([...owned, [descriptorRef, revision]]),
  });
  return new StrandTraversalCapture(metadata, async () => {
    const { descriptors } = await openCone();
    const bytes = await descriptors.readDescriptorRevision(graph, strandId, revision);
    const descriptor = readStrandBasisDescriptor(bytes, graph, strandId);
    const tips = new Map([...pinnedStrandTips(descriptor), ...owned]);
    return await CapturedConeBasis.of(crypto, graph, { seedRevision, tips });
  });
}

function collectOwnedStrandWriters(args: Readonly<{
  readonly graph: string;
  readonly strandId: string;
  readonly refs: ReadonlyMap<string, string>;
}>): Map<string, string> {
  const writers = buildStrandWritersPrefix(args.graph, args.strandId);
  const owned = new Map<string, string>();
  for (const [ref, tip] of args.refs) {
    if (ref.startsWith(writers)) {
      const writer = requireStrandWriterId({ graph: args.graph, prefix: writers, ref, head: tip });
      owned.set(MintId.strand(writer, args.strandId).encode(), tip);
    }
  }
  return owned;
}
