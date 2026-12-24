import ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import CODE from './ErrorCodePattern.ts';

/**
 * The two checked-in lists of the error-code adoption (#265):
 *
 * - `pending`: codes that `src/` may still pass as string literals. It only
 *   shrinks: adopting a family moves its codes to owner constants and deletes
 *   them here. `PendingListHistory` compares it with the branch point.
 * - `pinned`: every code value `src/` emitted at the base commit. Adoption
 *   must not add, rename or drop a value.
 */
export default class ErrorCodePolicy {
  readonly pending: ReadonlySet<string>;
  readonly pinned: ReadonlySet<string>;

  private constructor(pending: ReadonlySet<string>, pinned: ReadonlySet<string>) {
    this.pending = pending;
    this.pinned = pinned;
    Object.freeze(this);
  }

  /** The policy from the two list files, or the reason a line is not a code. */
  static parse(pendingText: string, pinnedText: string): ErrorCodePolicy | ErrorCodePolicyRefusal {
    const pending = ErrorCodePolicy.parseList('pending list', pendingText);
    if (pending instanceof ErrorCodePolicyRefusal) {
      return pending;
    }
    const pinned = ErrorCodePolicy.parseList('pinned list', pinnedText);
    return pinned instanceof ErrorCodePolicyRefusal ? pinned : new ErrorCodePolicy(pending, pinned);
  }

  /** One code per line; blank lines and `#` comments are skipped; a bad or repeated line refuses the list. */
  static parseList(name: string, text: string): ReadonlySet<string> | ErrorCodePolicyRefusal {
    const codes = new Set<string>();
    for (const line of text.split('\n').map((raw) => raw.trim()).filter(isListed)) {
      if (!CODE.test(line) || codes.has(line)) {
        return new ErrorCodePolicyRefusal(`${name}: line "${line}" is not a new error code`);
      }
      codes.add(line);
    }
    return codes;
  }
}

function isListed(line: string): boolean {
  return line !== '' && !line.startsWith('#');
}
