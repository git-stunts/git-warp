import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import Patch from '../../src/domain/types/Patch.ts';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import { CborPatchJournalAdapter } from '../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';
import SchemaTrailerCodec from './SchemaTrailerCodec.ts';

/** The schema of a retired patch, which no supported runtime writes. */
export const RETIRED = 1;
/** The schema of an ordinary patch. */
export const CURRENT = 2;

/** The node that the patch at `lamport` of `writer` adds. */
export function nodeAt(writer: string, lamport: number): string {
  return `${writer}-${String(lamport)}`;
}

/**
 * Appends one patch for each schema to a new chain of `writer`, oldest first, and returns the
 * commits. Each commit is well formed and its payload is readable, so only its schema
 * trailer separates a retired patch from a supported one (#1433).
 */
export async function appendSchemas(
  path: string,
  target: Readonly<{ graph: string; writer: string }>,
  schemas: readonly number[],
): Promise<readonly string[]> {
  const { graph, writer } = target;
  const plumbing = await Plumbing.createDefault({ cwd: path });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  try {
    const cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
    const commits: string[] = [];
    for (const [index, schema] of schemas.entries()) {
      const journal = new CborPatchJournalAdapter({
        assetStorage: new GitCasAssetStorageAdapter({ cas }),
        cas,
        codec,
        commitReader: history,
        commitMessageCodec: new SchemaTrailerCodec(schema),
        graph,
      });
      const lamport = index + 1;
      const parent = commits.at(-1) ?? null;
      const { sha } = await journal.appendPatch({
        patch: new Patch({
          writer,
          lamport,
          context: index === 0 ? {} : { [writer]: index },
          ops: [new NodeAdd(nodeAt(writer, lamport), new Dot(writer, lamport))],
          writes: [nodeAt(writer, lamport)],
        }),
        graph,
        writer,
        targetRef: buildWriterRef(graph, writer),
        expectedHead: parent,
        parent,
        attachments: [],
      });
      commits.push(sha);
    }
    return commits;
  } finally {
    await history.close();
  }
}
