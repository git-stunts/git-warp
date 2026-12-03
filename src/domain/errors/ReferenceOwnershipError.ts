import type OwnershipChangeRefusal from '../graph/reference/OwnershipChangeRefusal.ts';
import WarpError from './WarpError.ts';

/**
 * Local admission refused a change because it would invalidate an observed
 * position that bears ownership (#819, #1200 ruling amendment 5). The patch
 * builder throws it before it records any operation of the refused call, so
 * nothing of that call is written. `refusal` names the reason and the
 * protecting ownership fact; branch on it, not on the message.
 *
 * | Code | Description |
 * |------|-------------|
 * | `E_REFERENCE_OWNERSHIP_REFUSED` | The change would invalidate an observed ownership fact |
 */
export default class ReferenceOwnershipError extends WarpError {
  readonly refusal: OwnershipChangeRefusal;

  constructor(refusal: OwnershipChangeRefusal) {
    super(`Local admission refused the change: ${refusal.reason}`, 'E_REFERENCE_OWNERSHIP_REFUSED', {
      context: { reason: refusal.reason, attachment: refusal.protecting.attachment.toString() },
    });
    this.refusal = refusal;
  }
}
