import { describe, expect, it } from 'vitest';

import MergedPullRequest from '../../../../scripts/release-changelog/MergedPullRequest.ts';
import ReleaseChangelogComposer from '../../../../scripts/release-changelog/ReleaseChangelogComposer.ts';
import ReleaseChangelogError from '../../../../scripts/release-changelog/ReleaseChangelogError.ts';
import ReleaseNotesComposer from '../../../../scripts/release-notes/ReleaseNotesComposer.ts';

// Oracle: the maintainer ruling of 2026-12-29 on git-stunts/git-warp#1232. The expected files below
// are written by hand in the format of the released sections of CHANGELOG.md.

const ISSUE = 'https://github.com/git-stunts/git-warp/issues';
const PREAMBLE = `# Changelog

All notable changes to this project will be documented in this file.
`;
const RELEASED = `## [20.0.0] - 2026-10-03

### Fixed

- A released fix.
`;
const CHANGELOG = `${PREAMBLE}
## [Unreleased]

### Added

- An older entry that was written
  before the ruling ([#1](${ISSUE}/1)).

### Content reads

Optic reads node content metadata.

### Added

- An entry under a second heading with the same name.

${RELEASED}`;

const PULL_REQUESTS = [
  new MergedPullRequest({
    number: 12,
    body: `## Summary\r\n\r\n- Adds a page\r\n\r\n## Changelog\r\n\r\n<!-- one line for each entry -->\r\nFixed: A page no longer repeats an edge ([#12](${ISSUE}/12)).\r\nAdded: \`Warp.page()\` reads: one page.\r\n\r\n## Test plan\r\n\r\nFixed: this line is not an entry.\r\n`,
  }),
  new MergedPullRequest({ number: 9, body: '## Changelog\n\n- Added: A first entry.\n' }),
  new MergedPullRequest({ number: 10, body: '## Changelog\n\nnone\n\n## Test plan\n\n- unit\n' }),
  new MergedPullRequest({ number: 11, body: 'Bumps a dependency.\n' }),
];

const EXPECTED = `${PREAMBLE}
## [Unreleased]

## [21.0.0] - 2027-01-05

### Added

- An older entry that was written
  before the ruling ([#1](${ISSUE}/1)).
- A first entry.
- \`Warp.page()\` reads: one page.

### Content reads

Optic reads node content metadata.

### Added

- An entry under a second heading with the same name.

### Fixed

- A page no longer repeats an edge ([#12](${ISSUE}/12)).

${RELEASED}`;

const composer = new ReleaseChangelogComposer({ tag: 'v21.0.0', date: '2027-01-05' });

function compose(changelog: string, ...bodies: readonly string[]): string {
  return composer.compose({
    changelog,
    pullRequests: bodies.map((body, index) => new MergedPullRequest({ number: index + 40, body })),
  });
}

describe('ReleaseChangelogComposer', () => {
  it('folds the unreleased entries and the pull request entries into the dated section', () => {
    expect(composer.compose({ changelog: CHANGELOG, pullRequests: PULL_REQUESTS })).toBe(EXPECTED);
  });

  it('writes new sections in one fixed order when nothing is unreleased', () => {
    const composed = compose(
      `${PREAMBLE}\n## [Unreleased]\n\n${RELEASED}`,
      '## Changelog\n\nFixed: A fix.\nBreaking: A break.\n',
      '## Changelog\n\nAdded: An addition.\nFixed: Another fix.\n',
    );

    expect(composed).toBe(`${PREAMBLE}
## [Unreleased]

## [21.0.0] - 2027-01-05

### Breaking

- A break.

### Added

- An addition.

### Fixed

- A fix.
- Another fix.

${RELEASED}`);
  });

  describe('at the cutover from hand-written entries', () => {
    const handWritten = `${PREAMBLE}\n## [Unreleased]\n\n### Fixed\n\n- A hand-written fix.\n\n${RELEASED}`;
    const dated = (...bullets: readonly string[]) =>
      `${PREAMBLE}\n## [Unreleased]\n\n## [21.0.0] - 2027-01-05\n\n### Fixed\n\n${bullets.join('\n')}\n\n${RELEASED}`;

    it('takes a body section from the body, and nothing from a body without one', () => {
      expect(compose(handWritten, '## Summary\n\nFixed: this pull request wrote its entry by hand.\n', '## Changelog\n\nFixed: A body fix.\n'))
        .toBe(dated('- A hand-written fix.', '- A body fix.'));
    });

    it('writes an entry once when the body repeats the hand-written text', () => {
      expect(compose(handWritten, '## Changelog\n\nFixed: A hand-written fix.\n')).toBe(dated('- A hand-written fix.'));
    });

    it('keeps both texts when the body words the hand-written entry differently', () => {
      expect(compose(handWritten, '## Changelog\n\nFixed: The same fix, reworded.\n'))
        .toBe(dated('- A hand-written fix.', '- The same fix, reworded.'));
    });

    it('keeps two hand-written entries that differ in one number, for the release author to resolve', () => {
      const twice = handWritten.replace('- A hand-written fix.', '- Checks 804 codes.\n- Checks 803 codes.');

      expect(compose(twice, '## Changelog\n\nnone\n')).toBe(dated('- Checks 804 codes.', '- Checks 803 codes.'));
    });
  });

  it('keeps the same text in another section as an entry of its own', () => {
    const composed = compose(`${PREAMBLE}\n## [Unreleased]\n\n### Added\n\n- Same text.\n\n${RELEASED}`, '## Changelog\n\nRemoved: Same text.\nAdded: Same text.\n');

    expect(composed).toContain('### Added\n\n- Same text.\n\n### Removed\n\n- Same text.\n\n## [20.0.0]');
  });

  it('leaves its own output unchanged, also on a later day', () => {
    const later = new ReleaseChangelogComposer({ tag: 'v21.0.0', date: '2027-01-09' });

    expect(later.compose({ changelog: EXPECTED, pullRequests: PULL_REQUESTS })).toBe(EXPECTED);
  });

  it('adds only the new entries to a dated section that the release branch already holds', () => {
    const withIntro = EXPECTED.replace('2027-01-05\n', '2027-01-05\n\nA hand-written introduction.\n');
    const composed = composer.compose({
      changelog: withIntro,
      pullRequests: [...PULL_REQUESTS, new MergedPullRequest({ number: 13, body: '## Changelog\nFixed: A late fix.' })],
    });

    expect(composed).toBe(withIntro.replace(`edge ([#12](${ISSUE}/12)).\n`, `edge ([#12](${ISSUE}/12)).\n- A late fix.\n`));
  });

  it('puts a blank line between the prose of a section and its first bullet', () => {
    const composed = compose(`${PREAMBLE}\n## [Unreleased]\n\n### Release notes\n\nProse.\n\n${RELEASED}`,
      '## Changelog\n\nRelease notes: A note.\n');

    expect(composed).toContain('### Release notes\n\nProse.\n\n- A note.\n\n## [20.0.0]');
  });

  it('writes a section that the release notes composer reads', () => {
    const notes = new ReleaseNotesComposer({ repository: 'git-stunts/git-warp', tag: 'v21.0.0' }).compose({
      changelog: compose(CHANGELOG, '## Changelog\n\nBreaking: A break.\n'), summary: '## Verified', existing: null,
    });

    expect(notes).toContain('## git-warp 21.0.0 (2027-01-05)');
    expect(notes).toContain('### Breaking\n\n- A break.');
  });

  it.each([
    ['Improved: A better page.', '"Improved: A better page."'],
    ['Improved: A better page.', '"Improved" is not a changelog section; use one of: Release notes, '],
    ['added: A lower-case section.', '"added: A lower-case section."'],
    ['A line without a section', '"A line without a section"'],
    ['Added:', '"Added:"'],
    ['none\nAdded: Both.', '"none"'],
    ['<!-- the template comment -->', 'no entry'],
    ['```text\nAdded: An example.\n```', 'no entry'],
  ])('refuses the section text %j with the pull request number', (text, message) => {
    const run = () => compose(CHANGELOG, `## Changelog\n\n${text}\n`);

    expect(run).toThrow(ReleaseChangelogError);
    expect(run).toThrow('pull request #40');
    expect(run).toThrow(message);
  });

  it('does not read a changelog heading inside a code fence', () => {
    const changelog = `${PREAMBLE}\n## [Unreleased]\n\n### Fixed\n\n- A fix.\n\n${RELEASED}`;

    expect(compose(changelog, '```markdown\n## Changelog\n\nAdded: An example.\n```\n')).not.toContain('An example.');
  });

  it('ends the section at a thematic break, so a footer is not an entry', () => {
    expect(compose(CHANGELOG, '## Changelog\n\nAdded: An entry.\n\n---\nA footer.\n')).not.toContain('A footer.');
  });

  it('refuses a release that has no changelog text', () => {
    expect(() => compose(`${PREAMBLE}\n## [Unreleased]\n\n${RELEASED}`, '## Changelog\n\nnone\n'))
      .toThrow('no changelog text for 21.0.0');
  });

  it('refuses a changelog without an unreleased heading', () => {
    expect(() => compose(`${PREAMBLE}\n${RELEASED}`, '## Changelog\n\nAdded: X.\n')).toThrow('## [Unreleased]');
  });

  it('refuses unreleased text next to an existing dated section', () => {
    const both = EXPECTED.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Added\n\n- Stray.\n');

    expect(() => compose(both, '## Changelog\n\nnone\n')).toThrow('both');
  });

  it.each([['21.0.0', '2027-01-05'], ['v21.0', '2027-01-05'], ['v21.0.0', '5 January']])(
    'refuses the tag %j with the date %j', (tag, date) => {
      expect(() => new ReleaseChangelogComposer({ tag, date })).toThrow(ReleaseChangelogError);
    },
  );
});

describe('MergedPullRequest', () => {
  it.each([[0], [-1], [1.5]])('refuses the number %d', (number) => {
    expect(() => new MergedPullRequest({ number, body: '' })).toThrow(ReleaseChangelogError);
  });
});
