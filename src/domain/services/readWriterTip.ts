import type RefPort from '../../ports/RefPort.ts';

/**
 * Reads the tip of one writer ref, or null when the writer has no history (#1434).
 *
 * This is the one rule for "no tip". The port contract answers null for a missing ref, but
 * some ports answer an empty string, and that reply is a missing ref too. Reads of a lane or
 * strand writer ref whose answer would differ between the two replies come here.
 */
export default async function readWriterTip(
  refs: Pick<RefPort, 'readRef'>,
  writerRef: string,
): Promise<string | null> {
  const reply = await refs.readRef(writerRef);
  return typeof reply === 'string' && reply.length > 0 ? reply : null;
}
