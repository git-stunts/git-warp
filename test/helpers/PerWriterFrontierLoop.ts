import { buildWriterRef, buildWritersPrefix, parseWriterIdFromRef } from '../../src/domain/utils/RefLayout.ts';
import type RefPort from '../../src/ports/RefPort.ts';

/**
 * The per-writer frontier read that one ref listing replaces (#1228), kept as the oracle for
 * equivalence tests. It is the loop that `PatchDiscovery.discoverWriters` and
 * `SyncController.getFrontier` ran together: one listing of ref names, then one `readRef` for
 * each writer. On the Git adapter that is one Git process for the listing and one for each writer.
 */

/** The writer ids of `graph` as `PatchDiscovery.discoverWriters` lists them: parsed from ref names, sorted. */
export async function listedWriterIds(refs: Pick<RefPort, 'listRefs'>, graph: string): Promise<string[]> {
  const writerIds: string[] = [];
  for (const ref of await refs.listRefs(buildWritersPrefix(graph))) {
    const writerId = parseWriterIdFromRef(ref);
    if (writerId !== null) {
      writerIds.push(writerId);
    }
  }
  return writerIds.sort();
}

/** Writer id → tip of `graph`, read with one `readRef` for each listed writer; a writer without a tip is left out. */
export default async function perWriterFrontierLoop(
  refs: Pick<RefPort, 'listRefs' | 'readRef'>,
  graph: string,
): Promise<Map<string, string>> {
  const frontier = new Map<string, string>();
  for (const writerId of await listedWriterIds(refs, graph)) {
    const tip = await refs.readRef(buildWriterRef(graph, writerId));
    if (tip !== null && tip !== '') {
      frontier.set(writerId, tip);
    }
  }
  return frontier;
}
