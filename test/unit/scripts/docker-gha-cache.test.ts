import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OVERRIDE = 'docker/docker-compose.gha-cache.yml';

function repositoryText(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

describe('Docker test image layer cache', () => {
  it('stores only cache settings for the test service, never a build context', () => {
    const override = repositoryText(OVERRIDE);

    expect(override).toContain('cache_from:');
    expect(override).toContain('- type=gha,scope=git-warp-test-node22-slim');
    expect(override).toContain('- type=gha,scope=git-warp-test-node22-slim,mode=max');
    expect(override).not.toMatch(/^\s+context:/mu);
    expect(override).not.toMatch(/^\s+dockerfile:/mu);
  });

  it('adds the override only when CI asks for the Actions cache', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');

    expect(runner).toContain('if [[ "${GIT_WARP_DOCKER_GHA_CACHE:-0}" == 1 ]]; then');
    expect(runner).toContain(`compose+=(--file "$ROOT/${OVERRIDE}")`);
  });

  it('sets up Buildx and the cache runtime in every CI job that asks for the cache', () => {
    const workflow = repositoryText('.github/workflows/ci.yml');
    const jobs = workflow.split(/^ {2}(?=[a-z0-9-]+:\n)/mu).filter((job) => job.includes("GIT_WARP_DOCKER_GHA_CACHE: '1'"));

    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job).toContain('uses: docker/setup-buildx-action@');
      expect(job).toContain('uses: crazy-max/ghaction-github-runtime@');
    }
  });
});
