import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import type CommitPort from '../../src/ports/CommitPort.ts';
import type RefPort from '../../src/ports/RefPort.ts';
import { listedWriterIds } from './PerWriterFrontierLoop.ts';

/** What the scan asks of a commit message codec. */
export type TipMessageCodec = Readonly<{
  detectKind(message: string): string | null;
  decodePatch(message: string): Readonly<{ schema: number }>;
}>;

/**
 * The per-writer schema 1 scan that one ref listing and one batched commit read replace
 * (#1228), kept as the oracle for equivalence tests. It is the loop that
 * `CheckpointController._hasSchema1Patches` ran: one listing of ref names, then one `readRef`
 * and one `getNodeInfo` for each writer in sorted writer id order, until the first schema 1
 * patch. On the Git adapter that is up to two Git processes for each writer, plus one.
 */
export default async function perWriterSchema1Scan(
  persistence: Pick<RefPort, 'listRefs' | 'readRef'> & Pick<CommitPort, 'getNodeInfo'>,
  graph: string,
  codec: TipMessageCodec,
): Promise<boolean> {
  for (const writerId of await listedWriterIds(persistence, graph)) {
    const tip = await persistence.readRef(buildWriterRef(graph, writerId));
    if (tip === null || tip === '') {
      continue;
    }
    const { message } = await persistence.getNodeInfo(tip);
    if (codec.detectKind(message) === 'patch' && codec.decodePatch(message).schema === 1) {
      return true;
    }
  }
  return false;
}
