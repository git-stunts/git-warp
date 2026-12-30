import { renameSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReleaseGoalpost from '../../../../scripts/release-pr/ReleaseGoalpost.ts';
import ReleasePullRequest from '../../../../scripts/release-pr/ReleasePullRequest.ts';
import ReleaseBranch, { CHANGELOG, ROOT } from './ReleaseBranch.ts';

const TAG = 'v21.0.0';
const GENERATE = 'scripts/release-changelog/GenerateReleaseChangelog.ts';
const CHECK = 'scripts/release-changelog/CheckReleaseChangelog.ts';
const GATE = 'scripts/release-changelog/CheckChangelogEdits.ts';
const BODY = 'scripts/release-changelog/CheckPullRequestChangelog.ts';
const COMPOSE = 'scripts/release-pr/ComposeReleasePullRequest.ts';

let branch: ReleaseBranch;

beforeEach(() => {
  branch = new ReleaseBranch();
});

afterEach(() => {
  branch.remove();
});

const generate = () => branch.command(GENERATE, '--tag', TAG, '--date', '2027-01-05');
const compose = () => branch.command(COMPOSE, '--tag', TAG, '--goalpost', '804');
const check = () => branch.command(CHECK, '--tag', TAG);

/** Generates the section, commits it, and merges the release pull request as #50. */
async function release(beforeMerge: () => void = () => {}): Promise<void> {
  expect((await generate()).status).toBe(0);
  branch.commit('chore: release changelog');
  beforeMerge();
  branch.mergeRelease(50);
}

describe('entry scripts', () => {
  it.each([
    [GENERATE, 'usage: GenerateReleaseChangelog.ts --tag vX.Y.Z'],
    [CHECK, 'usage: CheckReleaseChangelog.ts --tag vX.Y.Z'],
    [GATE, 'usage: CheckChangelogEdits.ts --branch'],
    [BODY, 'usage: CheckPullRequestChangelog.ts --event'],
    [COMPOSE, 'usage: ComposeReleasePullRequest.ts --tag vX.Y.Z'],
  ])('%s runs under Node without a build and names its arguments', async (script, usage) => {
    const child = branch.run(process.execPath, [join(ROOT, script)]);

    expect(child.status).toBe(1);
    expect(child.stderr).toContain(usage);
    expect(await branch.command(script)).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining(usage) });
  });
});

// Oracle: git-stunts/git-warp#1644. The check gives the generator's answer for the same body.
describe('CheckPullRequestChangelog.ts', () => {
  const checkBody = (body: string | null) => {
    branch.write('event.json', JSON.stringify({ pull_request: { number: 7, body } }));
    return branch.command(BODY, '--event', 'event.json');
  };

  it.each([
    ['## Changelog\n\nFixed: A page.\nAdded: A name.\n', 'entries: 2'],
    ['## Changelog\r\n\r\nnone\r\n', 'entries: 0'],
    ['## Summary\n\nText.\n', 'no "## Changelog" section'],
    [null, 'no "## Changelog" section'],
  ])('accepts the body %j', async (body, answer) => {
    expect(await checkBody(body)).toMatchObject({ status: 0, stdout: expect.stringContaining(answer), stderr: '' });
  });

  it('refuses a body that the generator refuses, and names the line', async () => {
    const body = '## Changelog\n\n### Fixed\n\n- A page.\n';
    const checked = await checkBody(body);

    expect(checked).toMatchObject({ status: 1, stdout: '' });
    expect(checked.stderr).toContain('pull request #7: the changelog line "### Fixed" is not "<Section>: <text>"');
    branch.merge(7, body);
    branch.git('merge', '--quiet', 'main');
    expect(await generate()).toMatchObject({ status: 1, stderr: checked.stderr });
  });
});

describe('GenerateReleaseChangelog.ts', () => {
  it('writes a section that release-preflight.sh and release-guard.sh accept', async () => {
    const preflight = () => branch.run('bash', ['scripts/release-preflight.sh', '--stage', 'prep-pr']).stdout;
    const before = preflight();
    expect(before).toContain('FAIL REL-DOC-CHANGELOG-DATED');
    expect(before).toContain('no dated entry for 21.0.0 in CHANGELOG.md');

    const generated = await generate();

    expect(generated.status, generated.stderr).toBe(0);
    expect(branch.changelog()).toBe('# Changelog\n\n## [Unreleased]\n\n## [21.0.0] - 2027-01-05\n\n### Fixed\n\n'
      + '- An older fix.\n\n### Added\n\n- A new page.\n\n## [20.0.0] - 2026-10-03\n\n- Released.\n');
    const after = preflight();
    expect(after).toContain('PASS REL-DOC-CHANGELOG-DATED');
    expect(after).toContain('found dated entry for 21.0.0');
  });

  it('dates the section with the current day in UTC when no --date is given', async () => {
    vi.useFakeTimers({ now: new Date('2027-02-03T23:30:00Z'), toFake: ['Date'] });
    try {
      expect((await branch.command(GENERATE, '--tag', TAG)).status).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect(branch.changelog()).toContain('## [21.0.0] - 2027-02-03\n');
  });

  it('fails with the pull request number and leaves the file unchanged', async () => {
    branch.record(41, '## Changelog\n\nBetter: A new page.\n');

    const generated = await generate();

    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain('pull request #41');
    expect(branch.changelog()).toBe(CHANGELOG);
  });

  it('refuses a release branch that does not contain a pull request on main, until main is merged', async () => {
    branch.merge(42, '## Changelog\n\nBreaking: A late break.\n');

    const refused = await generate();

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('merge origin/main into the release branch');
    expect(branch.changelog()).toBe(CHANGELOG);

    branch.git('merge', '--quiet', '--no-edit', 'origin/main');
    expect((await generate()).status).toBe(0);
    expect(branch.changelog()).toContain('### Breaking\n\n- A late break.\n');
  });
});

describe('a maintenance release', () => {
  it('is refused by the generator with the way to write its section, and may edit CHANGELOG.md itself', async () => {
    branch.git('checkout', '--quiet', '-b', 'maintenance/20.x', 'v20.0.0');
    branch.git('checkout', '--quiet', '-b', 'release/v20.0.1');

    const generated = await branch.command(GENERATE, '--tag', 'v20.0.1');
    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain('A maintenance release does not use this command: write its dated section by hand on its release branch');

    branch.write('CHANGELOG.md', `${CHANGELOG}\n`);
    branch.commit('chore: release changelog');
    expect(await branch.command(GATE, '--branch', 'release/v20.0.1', '--base', 'maintenance/20.x', '--head', 'HEAD'))
      .toEqual({ status: 0, stdout: 'changelog edits: PASS\n', stderr: '' });
  });
});

describe('ComposeReleasePullRequest.ts', () => {
  it('generates the changelog first and writes no body until that change is committed', async () => {
    const first = await compose();

    expect(first.status).toBe(1);
    expect(first.stdout).toBe('');
    expect(first.stderr).toContain('commit and push CHANGELOG.md');
    expect(branch.changelog()).toContain('- A new page.');

    branch.commit('chore: release changelog');
    const second = await compose();

    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toBe(new ReleasePullRequest({ tag: TAG, goalpost: new ReleaseGoalpost('804') }).body());
  });

  it('writes no body when a pull request merged to main after the generator ran', async () => {
    await generate();
    branch.commit('chore: release changelog');
    branch.merge(42, '## Changelog\n\nBreaking: A late break.\n');

    const composed = await compose();

    expect(composed).toMatchObject({ status: 1, stdout: '' });
    expect(composed.stderr).toContain('merge origin/main into the release branch');
  });
});

describe('the pre-tag check', () => {
  const guard = (stage: string) => branch.run('bash', ['scripts/release-guard.sh', '--stage', stage, '--tag', TAG]).stdout;

  it('passes the merged release and lets release-guard.sh pass its final stage', async () => {
    await release();

    expect(await check()).toEqual({ status: 0, stdout: 'CHANGELOG.md accounts for the 2 pull requests in v21.0.0\n'
      + 'accepted without a "## Changelog" section, because they merged before the last commit that changed CHANGELOG.md: 0\n', stderr: '' });
    expect(guard('final-local')).toContain('PASS REL-DOC-CHANGELOG-COMPLETE CHANGELOG accounts for every pull request in v21.0.0\n    CHANGELOG.md accounts for the 2');
  });

  it('fails and names a pull request whose entry merged after the section was generated', async () => {
    await release(() => { branch.merge(42, '## Changelog\n\nBreaking: A late break.\n'); });

    const checked = await check();

    expect(checked.status).toBe(1);
    expect(checked.stderr).toContain('#42 has an entry that the v21.0.0 section does not hold');
    expect(checked.stderr).not.toContain('#41');
    const guarded = guard('final-local');
    expect(guarded).toContain('FAIL REL-DOC-CHANGELOG-COMPLETE');
    expect(guarded).toContain('    #42 has an entry');
  });

  it('fails on a late pull request without a section, and accepts it once its body says none', async () => {
    await release(() => { branch.merge(42, 'No section.\n'); });

    expect((await check()).stderr).toContain('#42 merged after the last change to CHANGELOG.md and has no "## Changelog" section');

    branch.record(42, '## Changelog\n\nnone\n');
    expect((await check()).status).toBe(0);
  });

  it('accepts a pull request without a section that the generator listed, and says so', async () => {
    const accepted = 'accepted without a "## Changelog" section, because they merged before the last commit that changed CHANGELOG.md: 1 #41\n';
    branch.record(41, 'It wrote its entry by hand.\n');
    await release(() => { branch.merge(42, 'No section.\n'); });

    const refused = await check();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(accepted);

    branch.record(42, '## Changelog\n\nnone\n');
    expect(await check()).toMatchObject({ status: 0, stdout: expect.stringContaining(accepted) });
    expect(guard('final-local')).toContain(`    ${accepted}`);
  });

  it('passes after the operator follows the runbook', async () => {
    await release(() => { branch.merge(42, '## Changelog\n\nBreaking: A late break.\n'); });
    branch.git('checkout', '--quiet', 'release/v21.0.0');
    branch.git('merge', '--quiet', '--no-edit', 'origin/main');

    expect((await generate()).status).toBe(0);
    branch.commit('chore: release changelog');
    branch.mergeRelease(51);

    expect((await check()).status).toBe(0);
  });

  it('leaves the entries of a release branch to the final stage', () => {
    expect(guard('prep-pr')).toContain('PASS REL-DOC-CHANGELOG-COMPLETE prep-pr leaves');
  });
});

describe('CheckChangelogEdits.ts', () => {
  const gate = (name: string, base: string, head = branch.head()) =>
    branch.command(GATE, '--branch', name, '--base', base, '--head', head);

  it('fails a CHANGELOG.md change outside a release branch, and passes the same change on one', async () => {
    const base = branch.head();
    branch.write('CHANGELOG.md', `${CHANGELOG}\n`);
    branch.commit('docs: changelog');

    const refused = await gate('feature/page', base);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('CHANGELOG.md');
    expect(await gate('release/v21.0.0', base)).toEqual({ status: 0, stdout: 'changelog edits: PASS\n', stderr: '' });
    expect((await gate('feature/page', branch.head())).status).toBe(0);
  });

  it('fails a pull request that renames CHANGELOG.md', async () => {
    const base = branch.head();
    renameSync(join(branch.directory, 'CHANGELOG.md'), join(branch.directory, 'HISTORY.md'));
    branch.commit('docs: rename the changelog');

    expect((await gate('feature/page', base)).status).toBe(1);
  });

  it('passes an ordinary pull request that is behind a release on main', async () => {
    branch.git('checkout', '--quiet', '-b', 'feature/page');
    branch.write('page.txt', 'a page\n');
    branch.commit('feat: page');
    branch.git('checkout', '--quiet', 'main');
    branch.write('CHANGELOG.md', `${CHANGELOG}\n`);
    branch.commit('chore: release changelog');

    const checked = await gate('feature/page', 'main', 'feature/page');

    expect(checked.status, checked.stderr).toBe(0);
  });

  it('fails when it cannot read the change', async () => {
    expect((await gate('feature/page', 'missing')).status).toBe(1);
  });

  it.each([['branch', ['', 'HEAD', 'HEAD']], ['base', ['feature/page', '', 'HEAD']], ['head', ['feature/page', 'HEAD', '']]] as const)(
    'refuses an empty --%s', async (_name, [name, base, head]) => {
      const refused = await gate(name, base, head);

      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('usage: CheckChangelogEdits.ts');
    },
  );
});
