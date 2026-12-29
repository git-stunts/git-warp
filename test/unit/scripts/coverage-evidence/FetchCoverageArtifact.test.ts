import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import CoverageArtifact from '../../../../scripts/coverage-evidence/CoverageArtifact.ts';
import CoverageArtifactDownload from '../../../../scripts/coverage-evidence/CoverageArtifactDownload.ts';
import type CoverageArtifactHost from '../../../../scripts/coverage-evidence/CoverageArtifactHost.ts';
import CoverageArtifactRefusal from '../../../../scripts/coverage-evidence/CoverageArtifactRefusal.ts';
import CoverageArtifactRequest from '../../../../scripts/coverage-evidence/CoverageArtifactRequest.ts';
import fetchCoverageArtifact from '../../../../scripts/coverage-evidence/FetchCoverageArtifact.ts';
import PullRequestHead from '../../../../scripts/coverage-evidence/PullRequestHead.ts';

// Oracle: git-stunts/git-warp#1297. Evidence comes only from the CI coverage artifact of the
// exact head, from a coverage-threshold job that succeeded. Nothing falls back to another
// head's artifact.

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A scratch directory that receives the downloaded artifact files. */
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'fetch-coverage-artifact-'));
  directories.push(directory);
  return directory;
}

function artifact(overrides: Partial<{ id: number; name: string; runId: number; headSha: string; expired: boolean }> = {}) {
  return new CoverageArtifact({ id: 7, name: `coverage-${HEAD}`, runId: 70, headSha: HEAD, expired: false, ...overrides });
}

class FakeHost implements CoverageArtifactHost {
  readonly requests: string[] = [];
  readonly downloads: string[] = [];
  /** The `measured-commit.txt` text that the downloaded artifact holds, or null for none. */
  measuredCommit: string | null = `${HEAD}\n`;
  constructor(
    private readonly artifacts: readonly CoverageArtifact[],
    private readonly conclusions: ReadonlyMap<number, string | null> = new Map([[70, 'success'], [71, 'success']]),
    private readonly pullRequest: PullRequestHead = new PullRequestHead({ headSha: HEAD, baseSha: BASE }),
  ) {}
  listArtifacts(name: string): readonly CoverageArtifact[] {
    this.requests.push(name);
    return this.artifacts;
  }
  jobConclusion(runId: number, job: string): string | null {
    expect(job).toBe('coverage-threshold');
    return this.conclusions.get(runId) ?? null;
  }
  pullRequestHead(): PullRequestHead {
    return this.pullRequest;
  }
  download(selected: CoverageArtifact, directory: string): void {
    this.downloads.push(`${selected.id}->${directory}`);
    if (this.measuredCommit !== null) writeFileSync(join(directory, 'measured-commit.txt'), this.measuredCommit);
  }
}

function refusalOf(result: CoverageArtifactDownload | CoverageArtifactRefusal): string {
  if (!(result instanceof CoverageArtifactRefusal)) throw new Error('expected a refusal');
  return result.reason;
}

describe('fetchCoverageArtifact', () => {
  it('downloads the artifact of the exact head from a successful coverage job', () => {
    const host = new FakeHost([artifact()]);
    const directory = scratch();
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), directory);

    expect(result).toBeInstanceOf(CoverageArtifactDownload);
    expect(result).toMatchObject({ directory, base: 'origin/main', artifact: { id: 7, headSha: HEAD } });
    expect(host.requests).toEqual([`coverage-${HEAD}`]);
    expect(host.downloads).toEqual([`7->${directory}`]);
  });

  it('downloads the artifact of the successful run by the ID it verified when two workflow runs uploaded the same head', () => {
    const host = new FakeHost([artifact(), artifact({ id: 9, runId: 71 })], new Map([[70, 'failure'], [71, 'success']]));
    const directory = scratch();
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), directory);

    expect(result).toMatchObject({ artifact: { id: 9, runId: 71 } });
    expect(host.downloads).toEqual([`9->${directory}`]);
  });

  it.each([
    ['no artifact', [], 'no coverage artifact'],
    ['only another head', [artifact({ name: `coverage-${OTHER}`, headSha: OTHER })], 'no coverage artifact'],
    ['an expired artifact', [artifact({ expired: true })], 'no coverage artifact'],
  ])('refuses %s without a fallback', (_label, artifacts, reason) => {
    const host = new FakeHost(artifacts);

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch()))).toContain(reason);
    expect(host.downloads).toEqual([]);
  });

  it('tells operators to recover an expired report by rerunning all CI jobs for that head', () => {
    const host = new FakeHost([artifact({ expired: true })]);

    const reason = refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch()));

    expect(reason).toContain('rerun all CI jobs for this head');
    expect(reason).toContain('shard artifacts expired');
    expect(host.downloads).toEqual([]);
  });

  it('refuses an artifact whose run names another head SHA', () => {
    const host = new FakeHost([artifact({ headSha: OTHER })]);

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch())))
      .toBe(`coverage artifact coverage-${HEAD} belongs to run 70 for ${OTHER}, not ${HEAD}`);
    expect(host.downloads).toEqual([]);
  });

  // Oracle: review finding F-5. A failed job needs a fix or a rerun; a running job needs a wait.
  it.each(['failure', 'cancelled'])('refuses a report from a coverage job that concluded %s and says to fix or rerun', (conclusion) => {
    const host = new FakeHost([artifact()], new Map([[70, conclusion]]));

    const reason = refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch()));
    expect(reason).toContain(`coverage-threshold in run 70 concluded ${conclusion}; its report is not usable evidence.`);
    expect(reason).toContain('rerun failed jobs while their shard inputs are available');
    expect(reason).toContain('rerun all CI jobs if shard artifacts expired');
    expect(host.downloads).toEqual([]);
  });

  it('refuses a report from a coverage job that has not concluded and says to wait', () => {
    const host = new FakeHost([artifact()], new Map([[70, null]]));

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch())))
      .toBe('coverage-threshold in run 70 has not concluded; wait for it to finish, then run the command again.');
    expect(host.downloads).toEqual([]);
  });

  // Oracle: review finding F-1. The job records the commit that it checked out and measured;
  // a report of any other tree (for example refs/pull/N/merge) is refused.
  it('refuses an artifact that measured another commit than the requested head', () => {
    const host = new FakeHost([artifact()]);
    host.measuredCommit = `${OTHER}\n`;

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch())))
      .toBe(`coverage artifact coverage-${HEAD} measured commit ${OTHER}, not ${HEAD}`);
  });

  it('refuses an artifact without a measured commit', () => {
    const host = new FakeHost([artifact()]);
    host.measuredCommit = null;

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), scratch())))
      .toBe(`coverage artifact coverage-${HEAD} has no measured-commit.txt, so it cannot show which commit CI measured. `
        + 'Rerun all CI jobs for this head to regenerate the report.');
  });

  it('diffs against the base commit that GitHub reports when the head is the pull request head', () => {
    const host = new FakeHost([artifact()], undefined, new PullRequestHead({ headSha: HEAD, baseSha: BASE }));
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD, pullRequest: 12 }), scratch());

    expect(result).toMatchObject({ base: BASE });
  });

  it('refuses a head that is not the current pull request head', () => {
    const host = new FakeHost([artifact()], undefined, new PullRequestHead({ headSha: OTHER, baseSha: BASE }));

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD, pullRequest: 12 }), scratch())))
      .toBe(`pull request #${12} head is ${OTHER}, not ${HEAD}`);
    expect(host.requests).toEqual([]);
  });
});

describe('coverage artifact values', () => {
  it.each(['abc123', 'A'.repeat(40), `${HEAD}0`])('refuses head %s that is not a full lowercase SHA', (head) => {
    expect(() => new CoverageArtifactRequest({ head })).toThrow('coverage-artifact: head must be a full 40-character SHA');
  });

  it.each([0, -1, 1.5])('refuses pull request number %s', (pullRequest) => {
    expect(() => new CoverageArtifactRequest({ head: HEAD, pullRequest })).toThrow('coverage-artifact: invalid pull request number');
  });

  it('refuses an artifact with an invalid identity', () => {
    expect(() => artifact({ id: 0 })).toThrow('coverage-artifact: invalid artifact');
    expect(() => artifact({ name: '' })).toThrow('coverage-artifact: invalid artifact');
    expect(() => new PullRequestHead({ headSha: HEAD, baseSha: 'origin/main' })).toThrow('coverage-artifact: invalid pull request head');
  });

  it('refuses a download without a directory or a base and a refusal without a reason', () => {
    expect(() => new CoverageArtifactDownload({ artifact: artifact(), directory: '', base: 'origin/main' }))
      .toThrow('coverage-artifact: invalid download');
    expect(() => new CoverageArtifactDownload({ artifact: artifact(), directory: 'scratch', base: '' }))
      .toThrow('coverage-artifact: invalid download');
    expect(() => new CoverageArtifactRefusal('')).toThrow('coverage-artifact: refusal without a reason');
  });
});
