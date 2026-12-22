import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OVERRIDE = 'docker/docker-compose.gha-cache.yml';
const WRITE_OVERRIDE = 'docker/docker-compose.gha-cache-write.yml';

function repositoryText(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

describe('Docker test image layer cache', () => {
  it('stores only read-only cache_from settings for the test service, never a build context', () => {
    const override = repositoryText(OVERRIDE);
    const writeOverride = repositoryText(WRITE_OVERRIDE);

    expect(override).toContain('cache_from:');
    expect(override).toContain('- type=gha,scope=git-warp-test-node22-slim');
    expect(override).not.toContain('cache_to:');
    expect(override).not.toMatch(/^\s+context:/mu);
    expect(override).not.toMatch(/^\s+dockerfile:/mu);

    expect(writeOverride).toContain('cache_to:');
    expect(writeOverride).toContain('- type=gha,scope=git-warp-test-node22-slim,mode=max');
    expect(writeOverride).not.toMatch(/^\s+context:/mu);
    expect(writeOverride).not.toMatch(/^\s+dockerfile:/mu);
  });

  it('adds the cache overrides only when CI asks for the Actions cache', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');

    expect(runner).toContain('if [[ "${GIT_WARP_DOCKER_GHA_CACHE:-0}" == 1 ]]; then');
    expect(runner).toContain(`compose+=(--file "$ROOT/${OVERRIDE}")`);
    expect(runner).toContain(`compose+=(--file "$ROOT/${WRITE_OVERRIDE}")`);
  });

  // Oracle: #1227 asks the CI log to show whether the tool download step came
  // from the cache. Compose prints only "Building" and "Built" unless the build
  // progress is plain, so the cached CI build must print plain progress.
  it('prints plain build progress for the cached CI build, so the log shows each cached step', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');

    expect(runner).toMatch(
      /compose=\(docker compose --progress plain --project-name "\$project" --file "\$ROOT\/docker\/docker-compose\.yml"\)/u,
    );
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
