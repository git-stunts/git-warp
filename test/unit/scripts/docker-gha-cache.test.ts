import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OVERRIDE = 'docker/docker-compose.gha-cache.yml';
const WRITE_OVERRIDE = 'docker/docker-compose.gha-cache-write.yml';
const BUILDX_SETUP = 'uses: docker/setup-buildx-action@';
const BUILDX_WORKFLOWS = Object.freeze(['.github/workflows/ci.yml', '.github/workflows/scale.yml']);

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
  // from the cache. `compose run --build` prints only "Building" and "Built",
  // even with plain progress (CI run 50978141513 at 1488972c0). So the cached CI
  // path builds in its own `compose build` step, with plain progress and its
  // output kept in the log, and then runs the built image.
  it('builds the cached CI image in its own plain-progress step, so the log shows each cached step', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');

    expect(runner).toMatch(
      /compose=\(docker compose --progress plain --project-name "\$project" --file "\$ROOT\/docker\/docker-compose\.yml"\)/u,
    );
    const build = runner.indexOf('"${compose[@]}" build test\n');
    const run = runner.indexOf('"${compose[@]}" run --detach --no-deps --name "$container" test sleep infinity');
    expect(build).toBeGreaterThan(0);
    expect(run).toBeGreaterThan(build);
    expect(runner).not.toContain('"${compose[@]}" run --build');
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

  // Oracle: the last 30 pull_request runs of CI on 2026-12-22. The post step of
  // `docker/setup-buildx-action` took 10 to 13 s on average in each of the 10 Docker jobs. It
  // runs `docker buildx rm`, which stops the BuildKit container (8.8 s in job test-convergence
  // of run 50962246833). GitHub deletes a hosted runner when its job ends, so the removal buys
  // nothing there. It would matter on a runner that outlives the job, so the rule holds only
  // while each of these jobs runs on a hosted runner.
  it.each(BUILDX_WORKFLOWS)('%s leaves the Buildx builder to the hosted runner it dies with', (path) => {
    const jobs = repositoryText(path).split(/^ {2}(?=[a-z0-9-]+:\n)/mu)
      .filter((job) => job.includes(BUILDX_SETUP));

    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      const setups = job.split(/\n {6}- /u).filter((step) => step.includes(BUILDX_SETUP));

      expect(job).toContain('\n    runs-on: ubuntu-latest\n');
      expect(setups).toHaveLength(1);
      expect(setups[0]).toMatch(/\n {8}with:\n {10}cleanup: false(?:\n|$)/u);
    }
  });

  it('finds every workflow that sets up Buildx', () => {
    const workflows = readdirSync(join(ROOT, '.github/workflows'))
      .map((name) => `.github/workflows/${name}`)
      .filter((path) => repositoryText(path).includes(BUILDX_SETUP));

    expect(workflows.sort()).toEqual([...BUILDX_WORKFLOWS].sort());
  });
});
