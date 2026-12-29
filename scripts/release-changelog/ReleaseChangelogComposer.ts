import { RELEASE_TAG } from '../release-pr/ReleasePullRequest.ts';
import ChangelogEntry from './ChangelogEntry.ts';
import type MergedPullRequest from './MergedPullRequest.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const UNRELEASED = '## [Unreleased]';
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export type ReleaseChangelogInput = Readonly<{
  changelog: string;
  pullRequests: readonly MergedPullRequest[];
}>;

/**
 * Builds the dated section of one release in the text of `CHANGELOG.md`. Text under
 * `## [Unreleased]` moves into the section, and the pull request entries follow it. It reads
 * and writes nothing itself.
 */
export default class ReleaseChangelogComposer {
  readonly version: string;
  readonly date: string;

  constructor({ tag, date }: { readonly tag: string; readonly date: string }) {
    if (!RELEASE_TAG.test(tag)) { throw new ReleaseChangelogError(`invalid release tag: '${tag}'`); }
    if (!DATE.test(date)) { throw new ReleaseChangelogError(`invalid release date: '${date}'`); }
    this.version = tag.slice(1);
    this.date = date;
    Object.freeze(this);
  }

  /**
   * The changelog with this release's section. A section that already exists keeps its text and
   * date and gets only the entries that it does not hold, so a second run changes nothing.
   */
  compose({ changelog, pullRequests }: ReleaseChangelogInput): string {
    const lines = changelog.split('\n');
    const start = lines.indexOf(UNRELEASED);
    if (start < 0) { throw new ReleaseChangelogError(`CHANGELOG.md has no "${UNRELEASED}" heading`); }
    const end = sectionEnd(lines, start);
    const unreleased = trimBlankLines(lines.slice(start + 1, end));
    const dated = lines.findIndex((line) => line.startsWith(`## [${this.version}]`));
    if (dated >= 0 && unreleased.length > 0) {
      throw new ReleaseChangelogError(`CHANGELOG.md has both unreleased text and a section for ${this.version}; move the text into one of them`);
    }
    return dated < 0
      ? this.#assemble(lines.slice(0, start), `## [${this.version}] - ${this.date}`, unreleased, lines.slice(end), pullRequests)
      : this.#recompose(lines, dated, pullRequests);
  }

  #recompose(lines: readonly string[], dated: number, pullRequests: readonly MergedPullRequest[]): string {
    const end = sectionEnd(lines, dated);
    const body = this.#withEntries(trimBlankLines(lines.slice(dated + 1, end)), pullRequests);
    return joinBlocks([lines.slice(0, dated + 1), body, lines.slice(end)]);
  }

  #assemble(
    before: readonly string[],
    heading: string,
    unreleased: readonly string[],
    after: readonly string[],
    pullRequests: readonly MergedPullRequest[],
  ): string {
    return joinBlocks([before, [UNRELEASED], [heading], this.#withEntries(unreleased, pullRequests), after]);
  }

  /** The section text with each new entry under its section heading, by pull request number. */
  #withEntries(body: readonly string[], pullRequests: readonly MergedPullRequest[]): readonly string[] {
    const entries = [...pullRequests]
      .sort((left, right) => left.number - right.number)
      .flatMap((pullRequest) => pullRequest.changelog().entries);
    let text = body;
    for (const section of ChangelogEntry.SECTIONS) {
      const bullets = new Set(entries.filter((entry) => entry.section === section).map((entry) => entry.bullet()));
      text = withBullets(text, section, [...bullets].filter((bullet) => !body.includes(bullet)));
    }
    if (text.length === 0) { throw new ReleaseChangelogError(`there is no changelog text for ${this.version}`); }
    return text;
  }
}

/** The index of the version heading after `start`, or the end of the file. */
function sectionEnd(lines: readonly string[], start: number): number {
  const next = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return next < 0 ? lines.length : next;
}

function trimBlankLines(lines: readonly string[]): readonly string[] {
  const first = lines.findIndex((line) => line.trim().length > 0);
  const last = lines.findLastIndex((line) => line.trim().length > 0);
  return first < 0 ? [] : lines.slice(first, last + 1);
}

/** Joins nonempty blocks with one blank line between them, and ends the file with one newline. */
function joinBlocks(blocks: readonly (readonly string[])[]): string {
  const texts = blocks.map((block) => trimBlankLines(block).join('\n')).filter((text) => text.length > 0);
  return `${texts.join('\n\n')}\n`;
}

/** Appends bullets to the first `### <section>` in `text`, or to a new one at the end. */
function withBullets(text: readonly string[], section: string, bullets: readonly string[]): readonly string[] {
  if (bullets.length === 0) { return text; }
  const heading = `### ${section}`;
  const start = text.indexOf(heading);
  if (start < 0) {
    return [...text, ...(text.length === 0 ? [] : ['']), heading, '', ...bullets];
  }
  const next = text.findIndex((line, index) => index > start && line.startsWith('### '));
  const end = next < 0 ? text.length : next;
  const held = trimBlankLines(text.slice(start, end));
  const continuesList = /^(?:- | {2,}\S)/u.test(held.at(-1) ?? '');
  const rest = text.slice(end);
  return [...text.slice(0, start), ...held, ...(continuesList ? [] : ['']), ...bullets, ...(rest.length === 0 ? [] : ['', ...rest])];
}
