import ChangelogEntry from './ChangelogEntry.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const COMMENT = /<!--[\s\S]*?-->/gu;
const HEADING = /^## Changelog\s*$/iu;
/** The next heading of the same or a higher level, or a thematic break before a footer. */
const END = /^(?:#{1,2} |(?:-{3,}|\*{3,}|_{3,})\s*$)/u;
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/u;
const NO_ENTRY = /^none\.?$/iu;

/** The `## Changelog` section of a pull request body: entry lines, or the single line `none`. */
export default class PullRequestChangelog {
  /** False when the body has no `## Changelog` section. */
  readonly present: boolean;
  readonly entries: readonly ChangelogEntry[];

  constructor(body: string) {
    const lines = PullRequestChangelog.#sectionLines(body);
    this.present = lines !== null;
    this.entries = Object.freeze(lines === null ? [] : PullRequestChangelog.#entries(lines));
    Object.freeze(this);
  }

  /** The nonblank lines of the section without comments and code fences, or null when there is no section. */
  static #sectionLines(body: string): readonly string[] | null {
    const kept: string[] = [];
    let found = false;
    let inside = false;
    let fenced = false;
    for (const line of body.replace(COMMENT, '').split(/\r?\n/u)) {
      if (FENCE.test(line)) {
        fenced = !fenced;
      } else if (!fenced && HEADING.test(line)) {
        found = true;
        inside = true;
      } else if (!fenced && END.test(line)) {
        inside = false;
      } else if (!fenced && inside && line.trim().length > 0) {
        kept.push(line.trim());
      }
    }
    return found ? kept : null;
  }

  static #entries(lines: readonly string[]): readonly ChangelogEntry[] {
    if (lines.length === 0) {
      throw new ReleaseChangelogError('the "## Changelog" section has no entry; write "<Section>: <text>" lines or "none"');
    }
    if (lines.length === 1 && NO_ENTRY.test(lines[0] ?? '')) {
      return [];
    }
    return lines.map((line) => {
      try {
        return ChangelogEntry.fromLine(line);
      } catch (error) {
        const reason = error instanceof ReleaseChangelogError ? error.message : String(error);
        throw new ReleaseChangelogError(`the changelog line "${line}" is not "<Section>: <text>": ${reason}`);
      }
    });
  }
}
