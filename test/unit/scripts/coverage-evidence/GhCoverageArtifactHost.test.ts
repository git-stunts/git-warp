import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import CoverageArtifact from '../../../../scripts/coverage-evidence/CoverageArtifact.ts';
import GhCoverageArtifactHost from '../../../../scripts/coverage-evidence/GhCoverageArtifactHost.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';

// Oracle: git-stunts/git-warp#1297 and review finding F-2. The adapter downloads exactly the
// artifact ID that fetchCoverageArtifact verified, never a run's artifact by name.

const HEAD = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function json(value: object): string {
  return JSON.stringify(value);
}

describe('GhCoverageArtifactHost', () => {
  it('lists the artifacts of one name and drops an artifact without a workflow run', () => {
    const commands = new FakeCommandRunner(() => json({ artifacts: [
      { id: 9, name: `coverage-${HEAD}`, expired: false, workflow_run: { id: 71, head_sha: HEAD } },
      { id: 8, name: `coverage-${HEAD}`, expired: true, workflow_run: null },
    ] }));
    const listed = new GhCoverageArtifactHost(commands).listArtifacts(`coverage-${HEAD}`);

    expect(listed).toEqual([new CoverageArtifact({ id: 9, name: `coverage-${HEAD}`, runId: 71, headSha: HEAD, expired: false })]);
    expect(commands.calls).toEqual([
      `gh api -X GET repos/{owner}/{repo}/actions/artifacts -f name=coverage-${HEAD} -f per_page=100`,
    ]);
  });

  it('refuses an artifact list that does not match the schema', () => {
    const commands = new FakeCommandRunner(() => json({ artifacts: [{ id: '9' }] }));

    expect(() => new GhCoverageArtifactHost(commands).listArtifacts('coverage-x')).toThrow();
  });

  it.each([['coverage-threshold', 'failure'], ['missing-job', null]])('reads the conclusion of job %s', (job, conclusion) => {
    const commands = new FakeCommandRunner(() => json({ jobs: [
      { name: 'test-node (22)', conclusion: 'success' }, { name: 'coverage-threshold', conclusion: 'failure' },
    ] }));

    expect(new GhCoverageArtifactHost(commands).jobConclusion(71, job)).toBe(conclusion);
    expect(commands.calls).toEqual(['gh api repos/{owner}/{repo}/actions/runs/71/jobs?filter=latest&per_page=100']);
  });

  it('reads the head and base commits of a pull request', () => {
    const commands = new FakeCommandRunner(() => json({ headRefOid: HEAD, baseRefOid: BASE }));

    expect(new GhCoverageArtifactHost(commands).pullRequestHead(1301)).toMatchObject({ headSha: HEAD, baseSha: BASE });
    expect(commands.calls).toEqual(['gh pr view 1301 --json headRefOid,baseRefOid']);
  });

  it('downloads the verified artifact by its ID and extracts it into the directory', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gh-coverage-artifact-'));
    directories.push(directory);
    const archive = join(directory, '.coverage-artifact.zip');
    const extracted: string[] = [];
    const commands = new FakeCommandRunner((line) => {
      if (line.startsWith('unzip ')) extracted.push(readFileSync(archive, 'utf8'));
      return 'zip bytes of artifact 9';
    });
    new GhCoverageArtifactHost(commands).download(
      new CoverageArtifact({ id: 9, name: `coverage-${HEAD}`, runId: 71, headSha: HEAD, expired: false }), directory);

    expect(commands.calls).toEqual([
      'gh api repos/{owner}/{repo}/actions/artifacts/9/zip',
      `unzip -q -o ${archive} -d ${directory}`,
    ]);
    expect(extracted).toEqual(['zip bytes of artifact 9']);
    expect(existsSync(archive)).toBe(false);
  });
});
