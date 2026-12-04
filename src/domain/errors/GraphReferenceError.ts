import WarpError, { type WarpErrorOptions } from './WarpError.ts';

/**
 * The stable `kind` of each graph reference error code (#819, #1285 ruling).
 * The class is not exported from the package root, so callers dispatch on
 * `code` and `kind`; both are documented in `docs/topics/structural-attachments.md`.
 */
export const GRAPH_REFERENCE_ERROR_KINDS = Object.freeze({
  E_GRAPH_REFERENCE_INVALID: 'invalid',
  E_GRAPH_REFERENCE_UNDECODABLE: 'undecodable',
  E_GRAPH_REFERENCE_NON_CANONICAL: 'non-canonical',
  E_GRAPH_REFERENCE_RESOLUTION_MISMATCH: 'resolution-mismatch',
  E_GRAPH_REFERENCE_SELF_OWNED: 'self-owned',
  E_GRAPH_REFERENCE_ADMISSION_CLOSED: 'admission-closed',
  E_GRAPH_REFERENCE_OWNER_UNOBSERVED: 'owner-unobserved',
});

/** Every refusal a graph reference descriptor or its bytes can report (#819). */
export type GraphReferenceErrorCode = keyof typeof GRAPH_REFERENCE_ERROR_KINDS;

/** The stable kind that names one graph reference error code. */
export type GraphReferenceErrorKind = (typeof GRAPH_REFERENCE_ERROR_KINDS)[GraphReferenceErrorCode];

/**
 * Error class for malformed graph references (#819).
 *
 * Resolution failures are not errors: a missing capability, an unsupported
 * schema and an unresolved locator are typed obstructions that a reading
 * returns. This error reports values that are not graph references at all.
 *
 * ## Error Codes
 *
 * | Code | Kind | Description |
 * |------|------|-------------|
 * | `E_GRAPH_REFERENCE_INVALID` | `invalid` | A descriptor part violates its constructor invariants |
 * | `E_GRAPH_REFERENCE_UNDECODABLE` | `undecodable` | Bytes are not a version 1 graph reference record |
 * | `E_GRAPH_REFERENCE_NON_CANONICAL` | `non-canonical` | Bytes decode, but re-encoding the reference gives other bytes |
 * | `E_GRAPH_REFERENCE_RESOLUTION_MISMATCH` | `resolution-mismatch` | A resolver answered for a reference it was not asked about |
 * | `E_GRAPH_REFERENCE_SELF_OWNED` | `self-owned` | An ownership fact would make a graph own itself |
 * | `E_GRAPH_REFERENCE_ADMISSION_CLOSED` | `admission-closed` | The activation gate refuses an owned reference until #821 lands |
 * | `E_GRAPH_REFERENCE_OWNER_UNOBSERVED` | `owner-unobserved` | An attach names an owner that the write does not observe |
 */
export default class GraphReferenceError extends WarpError {
  /** The stable kind of `code`. */
  readonly kind: GraphReferenceErrorKind;

  constructor(message: string, code: GraphReferenceErrorCode, options: Omit<WarpErrorOptions, 'code'> = {}) {
    super(message, code, options);
    this.kind = GRAPH_REFERENCE_ERROR_KINDS[code];
  }
}
