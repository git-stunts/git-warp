import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type CommandRunner from '../../../../scripts/coverage-evidence/CommandRunner.ts';
import GitHubReleaseHistory from '../../../../scripts/release-changelog/GitHubReleaseHistory.ts';
import MergedPullRequest from '../../../../scripts/release-changelog/MergedPullRequest.ts';
import ReleaseChangelogCheck from '../../../../scripts/release-changelog/ReleaseChangelogCheck.ts';
import ReleaseChangelogGenerator from '../../../../scripts/release-changelog/ReleaseChangelogGenerator.ts';
import type ReleaseHistory from '../../../../scripts/release-changelog/ReleaseHistory.ts';

const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [20.0.0] - 2026-10-03\n\n### Fixed\n\n- Released.\n';
const DATE = '2027-01-05';

class FakeHistory implements ReleaseHistory {
  readonly asked: string[] = [];
  readonly pullRequests: readonly MergedPullRequest[];
  readonly behind: number;

  constructor(pullRequests: readonly MergedPullRequest[], behind = 0) {
    this.pullRequests = pullRequests;
    this.behind = behind;
  }

  isReleased(tag: string): boolean {
    return tag === 'v20.0.0';
  }

  previousReleaseTag(): string {
    return 'v20.0.0';
  }

  commitsBehindMain(): number {
    return this.behind;
  }

  lastChangeOf(path: string): string {
    return `the last change of ${path}`;
  }

  pullRequestsMergedSince(revision: string): readonly MergedPullRequest[] {
    this.asked.push(revision);
    return this.pullRequests;
  }
}

let directory = '';
let path = '';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'git-warp-release-changelog-'));
  path = join(directory, 'CHANGELOG.md');
  writeFileSync(path, CHANGELOG);
});

afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe('ReleaseChangelogGenerator', () => {
  it('writes the entries merged since the previous release tag and reports what it read', () => {
    const history = new FakeHistory([
      new MergedPullRequest({ number: 7, body: '## Changelog\n\nAdded: A thing.\n' }),
      new MergedPullRequest({ number: 8, body: 'No section.' }),
      new MergedPullRequest({ number: 9, body: '## Changelog\n\nnone\n' }),
    ]);

    const report = new ReleaseChangelogGenerator({ history, path, date: DATE }).generate('v21.0.0');

    expect(history.asked).toEqual(['v20.0.0']);
    expect(readFileSync(path, 'utf8')).toContain('## [Unreleased]\n\n## [21.0.0] - 2027-01-05\n\n### Added\n\n- A thing.\n');
    expect(report).toContain('changelog entries: 1; pull requests merged since v20.0.0: 3');
    expect(report).toContain('without a "## Changelog" section: #8');
  });

  it('refuses a tag that is already released, and leaves the file as it is', () => {
    const history = new FakeHistory([new MergedPullRequest({ number: 7, body: '## Changelog\n\nAdded: A thing.\n' })]);

    expect(() => new ReleaseChangelogGenerator({ history, path, date: DATE }).generate('v20.0.0'))
      .toThrow('v20.0.0 is already released');
    expect(readFileSync(path, 'utf8')).toBe(CHANGELOG);
  });

  it('refuses a branch that is behind origin/main, and leaves the file as it is', () => {
    const history = new FakeHistory([new MergedPullRequest({ number: 7, body: '## Changelog\n\nAdded: A thing.\n' })], 2);

    expect(() => new ReleaseChangelogGenerator({ history, path, date: DATE }).generate('v21.0.0'))
      .toThrow('behind origin/main by 2 commit(s)');
    expect(readFileSync(path, 'utf8')).toBe(CHANGELOG);
  });

  it('leaves the file as it is when an entry is refused', () => {
    const history = new FakeHistory([new MergedPullRequest({ number: 7, body: '## Changelog\n\nBetter: A thing.\n' })]);

    expect(() => new ReleaseChangelogGenerator({ history, path, date: DATE }).generate('v21.0.0'))
      .toThrow('pull request #7');
    expect(readFileSync(path, 'utf8')).toBe(CHANGELOG);
  });
});

describe('ReleaseChangelogCheck', () => {
  const dated = '# Changelog\n\n## [Unreleased]\n\n## [21.0.0] - 2027-01-05\n\n### Added\n\n- A thing.\n\n### Fixed\n\n- A fix.\n';
  const verify = (changelog: string, tag: string, ...bodies: readonly string[]) => {
    writeFileSync(path, changelog);
    const history = new FakeHistory(bodies.map((body, index) => new MergedPullRequest({ number: index + 7, body })));
    return new ReleaseChangelogCheck({ history, path }).verify(tag);
  };

  it('accepts a section that holds every entry, and changes nothing', () => {
    expect(verify(dated, 'v21.0.0', '## Changelog\n\nAdded: A thing.\n', '## Changelog\n\nnone\n')).toContain('accounts for the 2 pull requests');
    expect(readFileSync(path, 'utf8')).toBe(dated);
  });

  it('names an entry that stands only under another section', () => {
    expect(() => verify(dated, 'v21.0.0', '## Changelog\n\nAdded: A thing.\n', '## Changelog\n\nRemoved: A thing.\n'))
      .toThrow('#8 has an entry that the v21.0.0 section does not hold');
  });

  it.each([
    ['a malformed entry', dated, 'v21.0.0', 'Better: A thing.', 'pull request #7'],
    ['a file without the dated section', CHANGELOG, 'v21.0.0', 'none', 'no dated section for 21.0.0'],
    ['a file with unreleased text', dated.replace('## [21', '- Stray.\n\n## [21'), 'v21.0.0', 'none', 'still has text under "## [Unreleased]"'],
    ['a tag that exists', CHANGELOG, 'v20.0.0', 'none', 'v20.0.0 is already released'],
    ['a value that is not a tag', dated, '21.0.0', 'none', "invalid release tag: '21.0.0'"],
  ])('refuses %s', (_name, changelog, tag, section, message) => {
    expect(() => verify(changelog, tag, `## Changelog\n\n${section}\n`)).toThrow(message);
  });
});

class FakeCommands implements CommandRunner {
  readonly calls: string[] = [];
  readonly answers: ReadonlyMap<string, string>;

  constructor(answers: ReadonlyMap<string, string>) {
    this.answers = answers;
  }

  text(command: string, args: readonly string[]): string {
    const line = [command, ...args].join(' ');
    this.calls.push(line);
    const answer = [...this.answers].find(([prefix]) => line.startsWith(prefix))?.[1];
    if (answer === undefined) throw new Error(`unexpected command: ${line}`);
    return answer;
  }

  bytes(command: string): Uint8Array {
    throw new Error(`unexpected command: ${command}`);
  }
}

describe('GitHubReleaseHistory', () => {
  it('keeps the merged pull requests whose merge commit is after the tag', () => {
    const commands = new FakeCommands(new Map([
      ['git rev-list v20.0.0..HEAD', 'aaa\nbbb\n'],
      ['gh pr list --state merged', JSON.stringify([
        { number: 3, body: 'Newer.', mergeCommit: { oid: 'bbb' } },
        { number: 2, body: '', mergeCommit: { oid: 'aaa' } },
        { number: 1, body: 'Released.', mergeCommit: { oid: 'ccc' } },
        { number: 4, body: 'Lost commit.', mergeCommit: null },
      ])],
    ]));

    expect(new GitHubReleaseHistory(commands).pullRequestsMergedSince('v20.0.0')).toEqual([
      new MergedPullRequest({ number: 3, body: 'Newer.' }),
      new MergedPullRequest({ number: 2, body: '' }),
    ]);
  });

  it('reads the nearest version tag, and not another tag', () => {
    const commands = new FakeCommands(new Map([['git describe', 'v20.0.0\n']]));

    expect(new GitHubReleaseHistory(commands).previousReleaseTag()).toBe('v20.0.0');
    expect(commands.calls).toEqual(['git describe --tags --abbrev=0 --match v[0-9]* HEAD']);
  });

  it('counts the commits of origin/main that HEAD does not contain', () => {
    const commands = new FakeCommands(new Map([['git rev-list --count HEAD..refs/remotes/origin/main', '3\n']]));

    expect(new GitHubReleaseHistory(commands).commitsBehindMain()).toBe(3);
  });

  it('reads the last commit that changed a path, and refuses a path without one', () => {
    const history = (answer: string) => new GitHubReleaseHistory(new FakeCommands(new Map([['git log -1 --format=%H -- CHANGELOG.md', answer]])));

    expect(history('abc\n').lastChangeOf('CHANGELOG.md')).toBe('abc');
    expect(() => history('').lastChangeOf('CHANGELOG.md')).toThrow("no commit in HEAD's history changed CHANGELOG.md");
  });

  it.each([['v20.0.0\n', true], ['', false]])('reads the tag list %j as released: %s', (listed, released) => {
    const commands = new FakeCommands(new Map([['git tag --list v20.0.0', listed]]));

    expect(new GitHubReleaseHistory(commands).isReleased('v20.0.0')).toBe(released);
  });
});
