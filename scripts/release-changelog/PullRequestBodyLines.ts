import ReleaseChangelogError from './ReleaseChangelogError.ts';

/** A code fence as CommonMark reads it: a backtick fence has no backtick in its info string. */
const FENCE = /^ {0,3}(?<marker>`{3,}(?=[^`]*$)|~{3,})(?<rest>.*)$/u;
const COMMENT_START = /^ {0,3}<!--/u;
const COMMENT_END = '-->';

/** The lines of a pull request body that are neither in a code fence nor in a comment that starts a line. */
export default class PullRequestBodyLines {
  readonly prose: readonly string[];

  constructor(body: string) {
    const prose: string[] = [];
    let fence: string | null = null;
    let commented = false;
    for (const line of body.split(/\r?\n/u)) {
      if (fence !== null) {
        fence = closes(line, fence) ? null : fence;
      } else if (commented || COMMENT_START.test(line)) {
        // Text after the end of a comment is prose, so an entry there is read and not dropped.
        const end = line.indexOf(COMMENT_END);
        commented = end < 0;
        if (!commented) { prose.push(line.slice(end + COMMENT_END.length)); }
      } else {
        fence = FENCE.exec(line)?.groups?.['marker'] ?? null;
        if (fence === null) { prose.push(line); }
      }
    }
    if (commented) {
      throw new ReleaseChangelogError('a line starts the comment "<!--" and no "-->" ends it, so the rest of the body cannot be read');
    }
    this.prose = Object.freeze(prose);
    Object.freeze(this);
  }
}

/** True when `line` has at least as many of the same fence characters as `opener`, and nothing after them. */
function closes(line: string, opener: string): boolean {
  const groups = FENCE.exec(line)?.groups;
  return groups?.['marker']?.startsWith(opener) === true && groups['rest']?.trim() === '';
}
