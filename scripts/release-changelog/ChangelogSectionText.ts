import type ChangelogEntry from './ChangelogEntry.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const UNRELEASED = '## [Unreleased]';

/** The text of one version section of `CHANGELOG.md`, without its version heading. */
export default class ChangelogSectionText {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    this.lines = Object.freeze([...lines]);
    Object.freeze(this);
  }

  /** The dated section of `version`. Refuses a file that the generator has not finished. */
  static released(changelog: string, version: string): ChangelogSectionText {
    const lines = changelog.split('\n');
    const dated = lines.findIndex((line) => line.startsWith(`## [${version}] - `));
    if (dated < 0) { throw new ReleaseChangelogError(`CHANGELOG.md has no dated section for ${version}`); }
    const unreleased = lines.indexOf(UNRELEASED);
    if (unreleased < 0) { throw new ReleaseChangelogError(`CHANGELOG.md has no "${UNRELEASED}" heading`); }
    const waiting = lines.slice(unreleased + 1, ChangelogSectionText.endOf(lines, unreleased));
    if (waiting.some((line) => line.trim().length > 0)) {
      throw new ReleaseChangelogError(`CHANGELOG.md still has text under "${UNRELEASED}"`);
    }
    return new ChangelogSectionText(lines.slice(dated + 1, ChangelogSectionText.endOf(lines, dated)));
  }

  /** The index of the version heading after `start`, or the end of the file. */
  static endOf(lines: readonly string[], start: number): number {
    const next = lines.findIndex((line, index) => index > start && line.startsWith('## '));
    return next < 0 ? lines.length : next;
  }

  /** True when the entry's bullet stands under a heading of its own section. The same text elsewhere is another entry. */
  holds(entry: ChangelogEntry): boolean {
    let inside = false;
    for (const line of this.lines) {
      if (line.startsWith('### ')) {
        inside = line === `### ${entry.section}`;
      } else if (inside && line === entry.bullet()) {
        return true;
      }
    }
    return false;
  }
}
