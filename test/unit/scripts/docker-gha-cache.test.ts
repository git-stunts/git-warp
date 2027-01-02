import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OVERRIDE = 'docker/docker-compose.gha-cache.yml';
const WRITE_OVERRIDE = 'docker/docker-compose.gha-cache-write.yml';
const BUILDX_SETUP = 'uses: docker/setup-buildx-action@';
const CI_WORKFLOW = '.github/workflows/ci.yml';
const BUILDX_WORKFLOWS = Object.freeze([CI_WORKFLOW, '.github/workflows/scale.yml']);
const CACHE_WRITE_SWITCH = 'GIT_WARP_DOCKER_GHA_CACHE_WRITE';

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
    const run = runner.indexOf('"${compose[@]}" run --detach --no-deps ${mounts[@]+"${mounts[@]}"} --name "$container" test sleep infinity');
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

  // Oracle: git-stunts/git-warp#1662, CI run 52802256970. When package.json changed, Docker took 20 s to
  // pack node_modules into a layer and 4 to 10 s to unpack the image, in each of 12 jobs. A job that starts
  // one container needs no image of its tree, so it does the steps of the later stages in the container.
  it('installs and builds beside the image build in a job that starts only one container', () => {
    const jobs = repositoryText(CI_WORKFLOW).split(/^ {2}(?=[a-z0-9-]+:\n)/mu)
      .filter((job) => job.includes("GIT_WARP_DOCKER_GHA_CACHE: '1'"));
    const singleRun = jobs.filter((job) => job.includes("      GIT_WARP_DOCKER_SINGLE_RUN: '1'\n")).map((job) => job.slice(0, job.indexOf(':')));
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');
    const override = repositoryText('docker/docker-compose.system-stage.yml');
    const dockerfile = repositoryText('docker/Dockerfile.node22-slim');

    // type-firewall-docker starts two containers from one image, and it writes the layer cache.
    expect(jobs.length - singleRun.length).toBe(1);
    expect(singleRun).toEqual(['type-firewall-packed', 'test-integration', 'test-attachment-bats', 'test-docs-units', 'coverage-shard']);
    expect(runner).toContain('compose+=(--file "$ROOT/docker/docker-compose.system-stage.yml")');
    // The tree is ready, and its build has passed, before the test container commits and tests it.
    expect(runner).toContain('\n    prepare_tree &\n    preparation_pid=$!\n');
    expect(runner).toContain('\n    install_dependencies "$preparation"\n');
    expect(runner).toContain('\n    wait "$preparation_pid"\n    commit_source\n');
    expect(override).toMatch(/\n {6}target: system\n/u);
    expect(dockerfile).toContain('\nFROM node:22-slim AS system\n');
    expect(dockerfile).toContain('\nFROM system AS deps\n');
    // Both routes install the same dependencies before the source arrives.
    for (const command of ['npm ci', 'npm --prefix test/fixtures/v20-reader ci --ignore-scripts --no-audit --no-fund']) {
      expect(dockerfile).toContain(`\nRUN ${command}\n`);
      expect(runner).toMatch(new RegExp(`\\n {4}${command}(?: --prefer-offline --no-audit --no-fund| &)?\\n`, 'u'));
    }
  });

  // Oracle: git-stunts/git-warp#1662. An archive of other dependencies must never reach a test container, so
  // the key names each file that install_dependencies reads. One job writes the archive, the others read it.
  it('restores the installed dependencies under a key of every file that decides them', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');
    const inputs = /\nDEPS_FILES=\(\n([^)]*)\)\n/u.exec(runner)?.[1]?.trim().split(/\s+/u) ?? [];
    const steps = repositoryText(CI_WORKFLOW).split(/\n {6}- /u).filter((step) => step.includes('path: .test-container/dependencies.tar.zst\n'));
    const keys = steps.map((step) => /\n {10}key: (.+)(?:\n|$)/u.exec(step)?.[1] ?? '');

    expect(inputs.length).toBeGreaterThan(0);
    expect(steps.map((step) => /uses: (actions\/cache\/\w+)@/u.exec(step)?.[1]))
      .toEqual(['actions/cache/restore', 'actions/cache/restore', 'actions/cache/restore', 'actions/cache/restore', 'actions/cache/save', 'actions/cache/restore']);
    expect(new Set(keys).size).toBe(1);
    for (const input of [...inputs, 'patches/**', 'scripts/RunDockerTestContainer.sh']) expect(keys[0]).toContain(`'${input}'`);
    expect(steps[4]).toContain("if: ${{ steps.plan.outputs.mode != 'docs' && matrix.shard == 1 && steps.dependencies.outputs.cache-hit != 'true' }}\n");
  });

  // Oracle: git-stunts/git-warp#1662. The compressed export took 32 s of type-firewall-docker in run 52845805345.
  it('exports an image that stays on the host without compression, and lets the cache writer use Compose', () => {
    const runner = repositoryText('scripts/RunDockerTestContainer.sh');

    expect(runner).toContain('if [[ "${GIT_WARP_DOCKER_GHA_CACHE_WRITE:-0}" == 1 || "${GIT_WARP_DOCKER_SINGLE_RUN:-0}" == 1 ]]; then\n    "${compose[@]}" build test\n  else\n');
    expect(runner).toContain('--set "test.output=type=image,name=docker.io/library/$project-test:latest,compression=uncompressed,unpack=true" test\n');
    // Bake may read the copy of the tracked files, and no other directory outside the checkout.
    expect(runner.match(/--allow [^\n]*?(?= --progress)/gu)).toEqual(['--allow "fs.read=$(cd "$context" && pwd -P)"']);
  });

  // Oracle: git-stunts/git-warp#1662. The plan gives shard 1 the coverage tests that read dist/, so only that job builds it.
  it('builds the distribution in each test container but those of coverage shards 2 and up', () => {
    const workflow = repositoryText(CI_WORKFLOW);
    const shard = workflow.split(/^ {2}(?=[a-z0-9-]+:\n)/mu).find((job) => job.startsWith('coverage-shard:\n')) ?? '';

    expect(workflow.match(/GIT_WARP_DOCKER_DISTRIBUTION:/gu)).toHaveLength(1);
    expect(shard).toContain("          GIT_WARP_DOCKER_DISTRIBUTION: ${{ matrix.shard == 1 && '1' || '0' }}\n");
    expect(repositoryText('scripts/RunDockerTestContainer.sh')).toContain('sh -euf -s "${GIT_WARP_DOCKER_DISTRIBUTION:-1}" <<');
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

  // Oracle: Docker's build documentation and the hosted runner's own report. "The default
  // `docker` driver supports the `inline`, `local`, `registry`, and `gha` cache backends, but
  // only if you have enabled the containerd image store" (docs.docker.com, cache storage
  // backends). The hosted runner has that store: its Docker Engine 29 reports
  // `driver-type: io.containerd.snapshotter.v1` in the Buildx setup log of each job. A
  // `docker-container` builder must be pulled and booted (10 s), and it hands each image to the
  // Docker daemon as a tarball (24 s for the 3 GB test image in job test-convergence of run
  // 50985861591). The `docker` driver builds into the daemon's own store.
  it('builds the CI test image in the hosted runner\'s own image store', () => {
    const jobs = repositoryText(CI_WORKFLOW).split(/^ {2}(?=[a-z0-9-]+:\n)/mu)
      .filter((job) => job.includes(BUILDX_SETUP) && !job.includes(CACHE_WRITE_SWITCH));

    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      const [setup] = job.split(/\n {6}- /u).filter((step) => step.includes(BUILDX_SETUP));

      expect(setup).toMatch(/\n {10}driver: docker(?:\n|$)/u);
    }
  });

  // Only a push to `main` writes the layer cache, and no pull request run can exercise that
  // write. So the one job that can write keeps the container builder for that event, which is
  // the builder that has written the cache until now.
  it('keeps the container builder for the cache write on main', () => {
    const writers = repositoryText(CI_WORKFLOW).split(/^ {2}(?=[a-z0-9-]+:\n)/mu)
      .filter((job) => job.includes(CACHE_WRITE_SWITCH));

    expect(writers).toHaveLength(1);
    const [setup] = (writers[0] ?? '').split(/\n {6}- /u).filter((step) => step.includes(BUILDX_SETUP));

    expect(writers[0]).toContain(`${CACHE_WRITE_SWITCH}: \${{ github.ref == 'refs/heads/main' && '1' || '0' }}`);
    expect(setup).toContain("\n          driver: ${{ github.ref == 'refs/heads/main' && 'docker-container' || 'docker' }}");
  });

  it('finds every workflow that sets up Buildx', () => {
    const workflows = readdirSync(join(ROOT, '.github/workflows'))
      .map((name) => `.github/workflows/${name}`)
      .filter((path) => repositoryText(path).includes(BUILDX_SETUP));

    expect(workflows.sort()).toEqual([...BUILDX_WORKFLOWS].sort());
  });
});
