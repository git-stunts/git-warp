import { describe, expect, it } from 'vitest';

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

function artifact(overrides: Partial<{ id: number; name: string; runId: number; headSha: string; expired: boolean }> = {}) {
  return new CoverageArtifact({ id: 7, name: `coverage-${HEAD}`, runId: 70, headSha: HEAD, expired: false, ...overrides });
}

class FakeHost implements CoverageArtifactHost {
  readonly requests: string[] = [];
  readonly downloads: string[] = [];
  constructor(
    private readonly artifacts: readonly CoverageArtifact[],
    private readonly conclusions: ReadonlyMap<number, string | null> = new Map([[70, 'success'], [71, 'success']]),
    private readonly pullRequest: PullRequestHead = new PullRequestHead({ headSha: HEAD, baseRef: 'main' }),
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
  }
}

function refusalOf(result: CoverageArtifactDownload | CoverageArtifactRefusal): string {
  if (!(result instanceof CoverageArtifactRefusal)) throw new Error('expected a refusal');
  return result.reason;
}

describe('fetchCoverageArtifact', () => {
  it('downloads the artifact of the exact head from a successful coverage job', () => {
    const host = new FakeHost([artifact()]);
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), 'scratch');

    expect(result).toBeInstanceOf(CoverageArtifactDownload);
    expect(result).toMatchObject({ directory: 'scratch', base: 'origin/main', artifact: { id: 7, headSha: HEAD } });
    expect(host.requests).toEqual([`coverage-${HEAD}`]);
    expect(host.downloads).toEqual(['7->scratch']);
  });

  it('takes the newest artifact when a rerun uploaded the same head twice', () => {
    const host = new FakeHost([artifact(), artifact({ id: 9, runId: 71 })]);
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), 'scratch');

    expect(result).toMatchObject({ artifact: { id: 9 } });
  });

  it.each([
    ['no artifact', [], 'no coverage artifact'],
    ['only another head', [artifact({ name: `coverage-${OTHER}`, headSha: OTHER })], 'no coverage artifact'],
    ['an expired artifact', [artifact({ expired: true })], 'no coverage artifact'],
  ])('refuses %s without a fallback', (_label, artifacts, reason) => {
    const host = new FakeHost(artifacts);

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), 'scratch'))).toContain(reason);
    expect(host.downloads).toEqual([]);
  });

  it('refuses an artifact whose run names another head SHA', () => {
    const host = new FakeHost([artifact({ headSha: OTHER })]);

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), 'scratch')))
      .toBe(`coverage artifact coverage-${HEAD} belongs to run 70 for ${OTHER}, not ${HEAD}`);
    expect(host.downloads).toEqual([]);
  });

  it.each([['failure'], ['cancelled'], [null]])('refuses a report from a coverage job that concluded %s', (conclusion) => {
    const host = new FakeHost([artifact()], new Map([[70, conclusion]]));

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD }), 'scratch')))
      .toContain(`coverage-threshold in run 70 concluded ${conclusion ?? 'nothing yet'}`);
    expect(host.downloads).toEqual([]);
  });

  it('diffs against the pull request base when the head is the pull request head', () => {
    const host = new FakeHost([artifact()], undefined, new PullRequestHead({ headSha: HEAD, baseRef: 'release/v21' }));
    const result = fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD, pullRequest: 12 }), 'scratch');

    expect(result).toMatchObject({ base: 'origin/release/v21' });
  });

  it('refuses a head that is not the current pull request head', () => {
    const host = new FakeHost([artifact()], undefined, new PullRequestHead({ headSha: OTHER, baseRef: 'main' }));

    expect(refusalOf(fetchCoverageArtifact(host, new CoverageArtifactRequest({ head: HEAD, pullRequest: 12 }), 'scratch')))
      .toBe(`pull request #12 head is ${OTHER}, not ${HEAD}`);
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
    expect(() => new PullRequestHead({ headSha: HEAD, baseRef: '' })).toThrow('coverage-artifact: invalid pull request head');
  });
});
