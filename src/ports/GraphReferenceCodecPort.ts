import type GraphReference from '../domain/graph/reference/GraphReference.ts';

/**
 * Canonical bytes of a graph reference (#819): domain
 * `git-warp/graph-reference`, version 1. Each reference has exactly one
 * encoding, and re-encoding a decoded reference reproduces the stored bytes.
 * `decode` throws `GraphReferenceError` for bytes that are not a canonical
 * version 1 reference; it never normalizes them.
 */
export default abstract class GraphReferenceCodecPort {
  abstract encode(_reference: GraphReference): Uint8Array;

  abstract decode(_bytes: Uint8Array): GraphReference;
}
