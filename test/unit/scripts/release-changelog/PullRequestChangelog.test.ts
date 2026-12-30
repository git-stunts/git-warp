import { describe, expect, it } from 'vitest';

import MergedPullRequest from '../../../../scripts/release-changelog/MergedPullRequest.ts';
import ReleaseChangelogError from '../../../../scripts/release-changelog/ReleaseChangelogError.ts';

// Oracle: https://spec.commonmark.org/0.31.2/ sections 4.5 (fenced code blocks) and 4.6 (HTML blocks, kind 2).

/** The entries that the body gives, as `<Section>: <text>`, or null when it has no section. */
function entries(body: string): readonly string[] | null {
  const { present, entries: read } = new MergedPullRequest({ number: 40, body }).changelog();
  return present ? read.map(({ section, text }) => `${section}: ${text}`) : null;
}

const FENCE = '```';
const ENTRY = '## Changelog\n\nAdded: only an example.\n';

describe('comments in a pull request body', () => {
  it('keeps a comment opener inside an entry as text, and reads the entries after it', () => {
    expect(entries('## Changelog\n\nFixed: Accepts a literal `<!--` in code.\nAdded: A second.\n\n## Test plan\n\n<!-- How? -->\n'))
      .toEqual(['Fixed: Accepts a literal `<!--` in code.', 'Added: A second.']);
  });

  it('reads the section after a comment opener inside an earlier line', () => {
    expect(entries('Mentions `<!--`.\n\n## Changelog\n\nFixed: X.\n\n<!-- end -->\n')).toEqual(['Fixed: X.']);
  });

  it('skips a comment that starts a line, over one line and over several', () => {
    expect(entries('<!--\n## Changelog\n\nAdded: hidden.\n-->\n')).toBeNull();
    expect(entries('## Changelog\n\n<!-- one -->\n<!--\nAdded: hidden.\n```\n-->\nFixed: X.\n')).toEqual(['Fixed: X.']);
  });

  it('reads an entry that follows the end of a comment on the same line', () => {
    expect(entries('## Changelog\n\n<!-- note --> Fixed: X.\n')).toEqual(['Fixed: X.']);
  });

  it('refuses a body with a comment that starts a line and does not end, with the pull request number', () => {
    const run = () => entries('## Changelog\n\nFixed: X.\n<!-- not closed\nAdded: Y.\n');

    expect(run).toThrow(ReleaseChangelogError);
    expect(run).toThrow('pull request #40: a line starts the comment "<!--"');
  });
});

describe('code fences in a pull request body', () => {
  it.each([
    ['a longer backtick fence', `\`\`\`\`markdown\n${FENCE}yaml\na: b\n${FENCE}\n${ENTRY}\`\`\`\`\n`],
    ['a tilde fence with a backtick fence in it', `~~~\n${FENCE}\n${ENTRY}~~~\n`],
    ['a fence whose inner line has an info string', `${FENCE}\n${FENCE}yaml\n${ENTRY}${FENCE}\n`],
    ['a fence that holds a comment opener', `${FENCE}\n<!--\n${ENTRY}${FENCE}\n`],
  ])('does not read an example inside %s', (_name, body) => {
    expect(entries(body)).toBeNull();
    expect(entries(`${body}\n## Changelog\n\nFixed: Real.\n`)).toEqual(['Fixed: Real.']);
  });

  it('closes a fence with a longer one, and does not open one with a backtick in the info string', () => {
    expect(entries(`${FENCE}\nx\n\`\`\`\`\`\n## Changelog\n\nFixed: Real.\n`)).toEqual(['Fixed: Real.']);
    expect(entries(`${FENCE}inline${FENCE}\n## Changelog\n\nFixed: Real.\n`)).toEqual(['Fixed: Real.']);
  });
});
