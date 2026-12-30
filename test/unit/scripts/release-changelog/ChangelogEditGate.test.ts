import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import ChangelogEditGate from '../../../../scripts/release-changelog/ChangelogEditGate.ts';

const CHANGELOG_CHANGE = ['src/index.ts', 'CHANGELOG.md'];

describe('ChangelogEditGate', () => {
  it.each([['feature/page'], ['train/changelog/a'], ['release/notes'], ['release/v21'], ['fix/release/v21.0.0']])(
    'refuses a CHANGELOG.md change from the branch %j and names the fix', (headBranch) => {
      const refusal = new ChangelogEditGate(headBranch).refusal(CHANGELOG_CHANGE);

      expect(refusal).toContain('CHANGELOG.md');
      expect(refusal).toContain('"## Changelog" section of the pull request body');
    },
  );

  it.each([['release/v21.0.0'], ['release/v21.0.0-rc.1']])('accepts the release pull request from %j', (headBranch) => {
    expect(new ChangelogEditGate(headBranch).refusal(CHANGELOG_CHANGE)).toBeNull();
  });

  it('accepts a change that does not touch the root changelog', () => {
    expect(new ChangelogEditGate('feature/page').refusal(['src/index.ts', 'packages/x/CHANGELOG.md'])).toBeNull();
  });
});

describe('repository wiring', () => {
  it('runs the gate in CI for each pull request, with the branch name passed as data', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const steps = workflow.split(/\n {6}- /u).filter((text) => text.includes('CheckChangelogEdits.ts'));
    const step = steps.join('\n');

    expect(steps).toHaveLength(1);
    expect(step).toContain("github.event_name == 'pull_request'");
    expect(step).toContain('HEAD_BRANCH: ${{ github.head_ref }}');
    expect(step).toContain('--branch "$HEAD_BRANCH" --base "$BASE" --head "$HEAD"');
    expect(step).not.toContain('continue-on-error');
  });

  it('runs the gate only for pull requests to main, so not for one to a maintenance line', () => {
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toMatch(/^ {2}pull_request:\n {4}branches: \[main\]$/mu);
  });

  it('has no union merge driver for the changelog', () => {
    expect(readFileSync('.gitattributes', 'utf8')).not.toContain('CHANGELOG.md');
  });

  it('tells contributors to put the entry in the pull request body', () => {
    const agents = readFileSync('AGENTS.md', 'utf8').replace(/\s+/gu, ' ');

    expect(agents).toContain('A pull request puts its changelog entry in the `## Changelog` section of its body and does not edit `CHANGELOG.md`');
    expect(readFileSync('.github/pull_request_template.md', 'utf8')).toMatch(/^## Changelog$/mu);
    expect(readFileSync('.github/CONTRIBUTING.md', 'utf8')).toMatch(/^## Changelog entries$/mu);
  });

  it('names every accepted section in the contributor guide and in the template', async () => {
    const { default: ChangelogEntry } = await import('../../../../scripts/release-changelog/ChangelogEntry.ts');

    for (const document of ['.github/CONTRIBUTING.md', '.github/pull_request_template.md']) {
      const text = readFileSync(document, 'utf8');
      for (const section of ChangelogEntry.SECTIONS) expect(text, `${document}: ${section}`).toContain(`\`${section}\``);
    }
  });
});
