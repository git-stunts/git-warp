import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import ReleaseGoalpost from '../../../../scripts/release-pr/ReleaseGoalpost.ts';
import ReleasePullRequest from '../../../../scripts/release-pr/ReleasePullRequest.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TAG = 'v21.0.0';
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- An older fix.\n\n## [20.0.0] - 2026-10-03\n\n- Released.\n';
const COMPOSE = ['scripts/release-pr/ComposeReleasePullRequest.ts', '--tag', TAG, '--goalpost', '804'];

/** A release branch in a scratch repository, with a stub `gh` that lists one merged pull request. */
class ReleaseBranch {
  readonly directory: string;
  readonly bin: string;

  constructor() {
    this.directory = mkdtempSync(join(tmpdir(), 'git-warp-release-branch-'));
    this.bin = mkdtempSync(join(tmpdir(), 'git-warp-release-bin-'));
    writeFileSync(join(this.directory, 'CHANGELOG.md'), CHANGELOG);
    writeFileSync(join(this.directory, 'package.json'), '{ "version": "21.0.0" }\n');
    writeFileSync(join(this.directory, 'jsr.json'), '{ "version": "21.0.0" }\n');
    mkdirSync(join(this.directory, 'scripts'));
    for (const script of ['release-preflight.sh', 'release-guard.sh']) {
      copyFileSync(join(ROOT, 'scripts', script), join(this.directory, 'scripts', script));
    }
    this.git('init', '--quiet', '--initial-branch=main');
    this.commit('release v20.0.0');
    this.git('tag', 'v20.0.0');
    writeFileSync(join(this.directory, 'source.txt'), 'a change\n');
    this.commit('Merge pull request #41');
    this.stub('npm', 'exit 1');
    this.listPullRequest('## Changelog\n\nAdded: A new page.\n');
  }

  /** Makes `gh pr list` report one pull request, merged by the current commit. */
  listPullRequest(body: string): void {
    writeFileSync(join(this.bin, 'pull-requests.json'),
      JSON.stringify([{ number: 41, body, mergeCommit: { oid: this.head() } }]));
    this.stub('gh', `[ "$1 $2" = "pr list" ] || exit 9\ncat "${join(this.bin, 'pull-requests.json')}"`);
  }

  head(): string {
    return this.git('rev-parse', 'HEAD').trim();
  }

  changelog(): string {
    return readFileSync(join(this.directory, 'CHANGELOG.md'), 'utf8');
  }

  commit(message: string): void {
    this.git('add', '.');
    this.git('commit', '--quiet', '-m', message);
  }

  node(script: string, ...args: readonly string[]) {
    return this.run(process.execPath, [join(ROOT, script), ...args]);
  }

  run(command: string, args: readonly string[]) {
    return spawnSync(command, args, {
      cwd: this.directory,
      encoding: 'utf8',
      env: {
        PATH: `${this.bin}:${process.env['PATH'] ?? ''}`,
        HOME: this.bin,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  }

  remove(): void {
    rmSync(this.directory, { force: true, recursive: true });
    rmSync(this.bin, { force: true, recursive: true });
  }

  private git(...args: readonly string[]): string {
    const result = this.run('git', args);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout;
  }

  private stub(name: string, script: string): void {
    writeFileSync(join(this.bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(this.bin, name), 0o755);
  }
}

let branch: ReleaseBranch;

beforeEach(() => {
  branch = new ReleaseBranch();
});

afterEach(() => {
  branch.remove();
});

describe('GenerateReleaseChangelog.ts', () => {
  it('writes a section that release-preflight.sh and release-guard.sh accept', () => {
    const preflight = () => branch.run('bash', ['scripts/release-preflight.sh', '--stage', 'prep-pr']).stdout;
    const before = preflight();
    expect(before).toContain('FAIL REL-DOC-CHANGELOG-DATED');
    expect(before).toContain('no dated entry for 21.0.0 in CHANGELOG.md');

    const generated = branch.node('scripts/release-changelog/GenerateReleaseChangelog.ts', '--tag', TAG, '--date', '2027-01-05');

    expect(generated.status, generated.stderr).toBe(0);
    expect(branch.changelog()).toBe('# Changelog\n\n## [Unreleased]\n\n## [21.0.0] - 2027-01-05\n\n### Fixed\n\n'
      + '- An older fix.\n\n### Added\n\n- A new page.\n\n## [20.0.0] - 2026-10-03\n\n- Released.\n');
    const after = preflight();
    expect(after).toContain('PASS REL-DOC-CHANGELOG-DATED');
    expect(after).toContain('found dated entry for 21.0.0');
  });

  it('fails with the pull request number and leaves the file unchanged', () => {
    branch.listPullRequest('## Changelog\n\nBetter: A new page.\n');

    const generated = branch.node('scripts/release-changelog/GenerateReleaseChangelog.ts', '--tag', TAG);

    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain('pull request #41');
    expect(branch.changelog()).toBe(CHANGELOG);
  });

  it('refuses to run without a tag', () => {
    const generated = branch.node('scripts/release-changelog/GenerateReleaseChangelog.ts');

    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain('usage: GenerateReleaseChangelog.ts --tag vX.Y.Z');
  });
});

describe('ComposeReleasePullRequest.ts', () => {
  const [script = '', ...args] = COMPOSE;

  it('generates the changelog first and writes no body until that change is committed', () => {
    const first = branch.node(script, ...args);

    expect(first.status).toBe(1);
    expect(first.stdout).toBe('');
    expect(first.stderr).toContain('commit and push CHANGELOG.md');
    expect(branch.changelog()).toContain('- A new page.');

    branch.commit('chore: release changelog');
    const second = branch.node(script, ...args);

    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toBe(new ReleasePullRequest({ tag: TAG, goalpost: new ReleaseGoalpost('804') }).body());
  });
});

describe('CheckChangelogEdits.ts', () => {
  it('fails a CHANGELOG.md change outside a release branch, and passes the same change on one', () => {
    const base = branch.head();
    writeFileSync(join(branch.directory, 'CHANGELOG.md'), `${CHANGELOG}\n`);
    branch.commit('docs: changelog');
    const check = (name: string, from: string) => branch.node('scripts/release-changelog/CheckChangelogEdits.ts',
      '--branch', name, '--base', from, '--head', branch.head());

    const refused = check('feature/page', base);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('CHANGELOG.md');
    expect(check('release/v21.0.0', base).status).toBe(0);
    expect(check('feature/page', branch.head()).status).toBe(0);
  });

  it('passes an ordinary pull request that is behind a release on main', () => {
    const git = (...args: readonly string[]) => expect(branch.run('git', args).status).toBe(0);
    git('checkout', '--quiet', '-b', 'feature/page');
    writeFileSync(join(branch.directory, 'page.txt'), 'a page\n');
    branch.commit('feat: page');
    git('checkout', '--quiet', 'main');
    writeFileSync(join(branch.directory, 'CHANGELOG.md'), `${CHANGELOG}\n`);
    branch.commit('chore: release changelog');

    const checked = branch.node('scripts/release-changelog/CheckChangelogEdits.ts',
      '--branch', 'feature/page', '--base', 'main', '--head', 'feature/page');

    expect(checked.status, checked.stderr).toBe(0);
  });

  it('fails when it cannot read the change, or has no change to read', () => {
    const script = 'scripts/release-changelog/CheckChangelogEdits.ts';

    expect(branch.node(script, '--branch', 'feature/page', '--base', 'missing', '--head', 'HEAD').status).toBe(1);
    expect(branch.node(script, '--branch', 'feature/page').stderr).toContain('usage: CheckChangelogEdits.ts');
  });
});
