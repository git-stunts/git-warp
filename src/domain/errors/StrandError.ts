import WarpError, { type WarpErrorOptions } from './WarpError.ts';

/**
 * Error class for strand descriptor and materialization operations.
 *
 * It owns its error codes as frozen static constants (#265). Throw sites pass
 * `StrandError.<CODE>`, never a string literal.
 *
 * ## Error Codes
 *
 * | Code | Description |
 * |------|-------------|
 * | `E_STRAND_INVALID_ARGS` | Strand options are missing or malformed |
 * | `E_STRAND_ID_INVALID` | The strand id is invalid |
 * | `E_STRAND_ALREADY_EXISTS` | A strand descriptor already exists for the id |
 * | `E_STRAND_NOT_FOUND` | The requested strand descriptor does not exist |
 * | `E_STRAND_CORRUPT` | The stored strand descriptor blob is invalid |
 * | `E_STRAND_MISSING_OBJECT` | The strand ref points at a missing blob |
 * | `E_STRAND_COORDINATE_INVALID` | The strand base observation coordinate is invalid |
 * | `E_STRAND_NAME_AMBIGUOUS` | More than one strand has the requested name; use a strand id |
 * | `E_STRAND_GRAPH_MISMATCH` | The strand descriptor names another graph |
 * | `E_STRAND_CREATION_TOKEN_MISMATCH` | The creation token created a strand with another name |
 * | `E_STRAND_BRAID_SELF` | A strand cannot braid with itself |
 * | `E_STRAND_REENTRANT` | A strand patch started inside another strand patch |
 * | `E_STRAND_EMPTY_INTENT` | A strand intent has no operations |
 * | `E_STRAND_CONE_CEILING` | The stored strand has a clipped parent frontier |
 * | `E_OP_RECORD_INVALID_TARGET` | An operation record target is not a `ConflictTarget` |
 * | `STRAND_ERROR` | Generic/default strand error |
 */
export default class StrandError extends WarpError {
  static readonly E_STRAND_INVALID_ARGS = 'E_STRAND_INVALID_ARGS';
  static readonly E_STRAND_ID_INVALID = 'E_STRAND_ID_INVALID';
  static readonly E_STRAND_ALREADY_EXISTS = 'E_STRAND_ALREADY_EXISTS';
  static readonly E_STRAND_NOT_FOUND = 'E_STRAND_NOT_FOUND';
  static readonly E_STRAND_CORRUPT = 'E_STRAND_CORRUPT';
  static readonly E_STRAND_MISSING_OBJECT = 'E_STRAND_MISSING_OBJECT';
  static readonly E_STRAND_COORDINATE_INVALID = 'E_STRAND_COORDINATE_INVALID';
  static readonly E_STRAND_NAME_AMBIGUOUS = 'E_STRAND_NAME_AMBIGUOUS';
  static readonly E_STRAND_GRAPH_MISMATCH = 'E_STRAND_GRAPH_MISMATCH';
  static readonly E_STRAND_CREATION_TOKEN_MISMATCH = 'E_STRAND_CREATION_TOKEN_MISMATCH';
  static readonly E_STRAND_BRAID_SELF = 'E_STRAND_BRAID_SELF';
  static readonly E_STRAND_REENTRANT = 'E_STRAND_REENTRANT';
  static readonly E_STRAND_EMPTY_INTENT = 'E_STRAND_EMPTY_INTENT';
  static readonly E_STRAND_CONE_CEILING = 'E_STRAND_CONE_CEILING';
  static readonly E_OP_RECORD_INVALID_TARGET = 'E_OP_RECORD_INVALID_TARGET';
  static readonly STRAND_ERROR = 'STRAND_ERROR';

  constructor(message: string, options: WarpErrorOptions = {}) {
    super(message, StrandError.STRAND_ERROR, options);
  }
}
