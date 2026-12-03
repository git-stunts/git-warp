import type OwnershipChangeRefusal from '../graph/reference/OwnershipChangeRefusal.ts';
import type { OwnershipChangeRefusalReason } from '../graph/reference/OwnershipChangeRefusal.ts';
import WarpError from './WarpError.ts';

/**
 * Local admission refused a change because it would invalidate an observed
 * position that bears ownership (#819, #1200 ruling amendment 5). The patch
 * builder throws it before it records any operation of the refused call, so
 * nothing of that call is written. `refusal` names the reason and the
 * protecting ownership fact; branch on it, not on the message.
 *
 * The class is not exported from the package root (#1285 ruling). Callers
 * dispatch on `code` and `kind`; `kind` is the refusal reason.
 *
 * | Code | Kind | Description |
 * |------|------|-------------|
 * | `E_REFERENCE_OWNERSHIP_REFUSED` | `owner-removal` | The change removes a node or edge that bears an observed ownership fact |
 * | `E_REFERENCE_OWNERSHIP_REFUSED` | `endpoint-removal` | The change removes an endpoint node of an edge that bears an observed ownership fact |
 * | `E_REFERENCE_OWNERSHIP_REFUSED` | `owned-slot-change` | The change clears or replaces a slot that holds an observed ownership fact |
 */
export default class ReferenceOwnershipError extends WarpError {
  readonly refusal: OwnershipChangeRefusal;
  /** The stable kind: the refusal reason. */
  readonly kind: OwnershipChangeRefusalReason;

  constructor(refusal: OwnershipChangeRefusal) {
    super(`Local admission refused the change: ${refusal.reason}`, 'E_REFERENCE_OWNERSHIP_REFUSED', {
      context: { reason: refusal.reason, attachment: refusal.protecting.attachment.toString() },
    });
    this.refusal = refusal;
    this.kind = refusal.reason;
  }
}
