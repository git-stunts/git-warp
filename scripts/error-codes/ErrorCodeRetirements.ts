import ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import CODE from './ErrorCodePattern.ts';

const WHITESPACE = /\s/u;

/**
 * Pinned code values that left `src/` on purpose (#265), from
 * `policy/error-code-retirements.txt`: one `CODE reason` line each, where the
 * reason names the issue or pull request and why. A pinned value may leave the
 * pinned list only with a line here.
 */
export default class ErrorCodeRetirements {
  readonly reasons: ReadonlyMap<string, string>;

  private constructor(reasons: ReadonlyMap<string, string>) {
    this.reasons = reasons;
    Object.freeze(this);
  }

  /** The retirements, or the reason a line is not a new code with a reason. */
  static parse(text: string): ErrorCodeRetirements | ErrorCodePolicyRefusal {
    const reasons = new Map<string, string>();
    for (const line of text.split('\n').map((raw) => raw.trim()).filter(isListed)) {
      const [code, reason] = split(line);
      if (!CODE.test(code) || reason === '' || reasons.has(code)) {
        return new ErrorCodePolicyRefusal(`retirement list: line "${line}" is not a new code with a reason`);
      }
      reasons.set(code, reason);
    }
    return new ErrorCodeRetirements(reasons);
  }
}

function isListed(line: string): boolean {
  return line !== '' && !line.startsWith('#');
}

/** The code before the first space, and the trimmed reason after it; the reason is empty without a space. */
function split(line: string): readonly [string, string] {
  const space = line.search(WHITESPACE);
  return space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space).trim()];
}
