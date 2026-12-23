import type RefPort from '../../ports/RefPort.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../utils/RefLayout.ts';

/**
 * Reads the tip of every writer of a graph with one ref listing: writer id → tip (#1228).
 *
 * It replaces a listing of the writer refs followed by one `readRef` for each writer, and it
 * keeps the rules of that loop. A ref under the writers prefix that is not a valid writer ref
 * is left out. A writer whose ref has no target is left out. The answer is in sorted writer id
 * order, which is the order of writer discovery, whatever the order of the listing.
 */
export default async function readWriterTips(
  refs: Pick<RefPort, 'readRefTargets'>,
  graphName: string,
): Promise<Map<string, string>> {
  const tips = new Map<string, string>();
  for (const [ref, tip] of await refs.readRefTargets(buildWritersPrefix(graphName))) {
    const writerId = parseWriterIdFromRef(ref);
    if (writerId !== null && tip !== '') {
      tips.set(writerId, tip);
    }
  }
  // Map keys are distinct, so the comparison never meets two equal ids.
  return new Map([...tips].sort(([left], [right]) => (left < right ? -1 : 1)));
}
