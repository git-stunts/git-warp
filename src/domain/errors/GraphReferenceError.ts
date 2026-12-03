import WarpError, { type WarpErrorOptions } from './WarpError.ts';

/** Every refusal a graph reference descriptor or its bytes can report (#819). */
export type GraphReferenceErrorCode =
  | 'E_GRAPH_REFERENCE_INVALID'
  | 'E_GRAPH_REFERENCE_UNDECODABLE'
  | 'E_GRAPH_REFERENCE_NON_CANONICAL'
  | 'E_GRAPH_REFERENCE_RESOLUTION_MISMATCH'
  | 'E_GRAPH_REFERENCE_SELF_OWNED'
  | 'E_GRAPH_REFERENCE_ADMISSION_CLOSED'
  | 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED';

/**
 * Error class for malformed graph references (#819).
 *
 * Resolution failures are not errors: a missing capability, an unsupported
 * schema and an unresolved locator are typed obstructions that a reading
 * returns. This error reports values that are not graph references at all.
 *
 * ## Error Codes
 *
 * | Code | Description |
 * |------|-------------|
 * | `E_GRAPH_REFERENCE_INVALID` | A descriptor part violates its constructor invariants |
 * | `E_GRAPH_REFERENCE_UNDECODABLE` | Bytes are not a version 1 graph reference record |
 * | `E_GRAPH_REFERENCE_NON_CANONICAL` | Bytes decode, but re-encoding the reference gives other bytes |
 * | `E_GRAPH_REFERENCE_RESOLUTION_MISMATCH` | A resolver answered for a reference it was not asked about |
 * | `E_GRAPH_REFERENCE_SELF_OWNED` | An ownership fact would make a graph own itself |
 * | `E_GRAPH_REFERENCE_ADMISSION_CLOSED` | The activation gate refuses an owned reference until #821 lands |
 * | `E_GRAPH_REFERENCE_OWNER_UNOBSERVED` | An attach names an owner that the write does not observe |
 */
export default class GraphReferenceError extends WarpError {
  constructor(message: string, code: GraphReferenceErrorCode, options: Omit<WarpErrorOptions, 'code'> = {}) {
    super(message, code, options);
  }
}
