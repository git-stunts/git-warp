import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const COMPOSE_FILES = Object.freeze([
  Object.freeze({ path: 'docker/docker-compose.yml', buildCount: 2 }),
  Object.freeze({ path: 'docker/docker-compose.watch.yml', buildCount: 1 }),
  Object.freeze({ path: 'docker/docker-compose.test.yml', buildCount: 3 }),
  Object.freeze({ path: 'docker/docker-compose.hermetic.yml', buildCount: 1 }),
]);

const HERMETIC_COMPOSE = 'docker/docker-compose.hermetic.yml';
const NO_REMOTES_MARKER = '[hermetic] verified: no git remotes present in image';
const PREPARE_SCRIPT = 'scripts/PrepareDockerWorkspace.sh';
const REMOTE_CHECK_SCRIPT = 'scripts/CheckHermeticWorkspace.sh';

const TEST_DOCKERFILES = Object.freeze([
  'docker/Dockerfile.node22',
  'docker/Dockerfile.node22-slim',
  'docker/Dockerfile.bun',
  'docker/Dockerfile.deno',
]);

const DEPENDENCY_INSTALL_DOCKERFILES = Object.freeze([
  'docker/Dockerfile.node22',
  'docker/Dockerfile.node22-slim',
  'docker/Dockerfile.bun',
  'docker/Dockerfile.deno',
  'docker/Dockerfile.benchmark',
]);

describe('Docker source context', () => {
  it('advertises only supported runtime routes in the full matrix', () => {
    const manifest = readFileSync(join(ROOT, 'package.json'), 'utf8');
    const matrix = readFileSync(join(ROOT, 'docker/docker-compose.test.yml'), 'utf8');

    expect(manifest).not.toContain('"test:node20"');
    expect(manifest).toMatch(/"node": ">=22\.0\.0"/u);
    expect(matrix).not.toContain('node20');
    expect(captureValues(matrix, /^ {2}(test-[^:]+):$/gmu))
      .toEqual(['test-node22', 'test-bun', 'test-deno']);
    expect(captureValues(matrix, /^ {4}profiles: \[(\w+), full\]$/gmu))
      .toEqual(['node22', 'bun', 'deno']);
    expect(existsSync(join(ROOT, 'docker/Dockerfile.node20'))).toBe(false);
  });

  it.each(COMPOSE_FILES)(
    '$path resolves every build from the invoking checkout root',
    ({ path, buildCount }) => {
      const composePath = join(ROOT, path);
      const source = readFileSync(composePath, 'utf8');
      const contexts = captureValues(source, /^\s+context:\s+(\S+)\s*$/gmu);
      const dockerfiles = captureValues(source, /^\s+dockerfile:\s+(\S+)\s*$/gmu);

      expect(contexts).toHaveLength(buildCount);
      expect(dockerfiles).toHaveLength(buildCount);
      for (const context of contexts) {
        expect(resolve(dirname(composePath), runnerContextFallback(context))).toBe(resolve(ROOT));
      }
      for (const dockerfile of dockerfiles) {
        expect(dockerfile.startsWith('git-warp/')).toBe(false);
        expect(existsSync(join(ROOT, dockerfile))).toBe(true);
      }
    },
  );

  it.each(TEST_DOCKERFILES)(
    '%s copies only from the checkout-root build context',
    (path) => {
      const source = readFileSync(join(ROOT, path), 'utf8');

      expect(source).not.toMatch(/^COPY\s+git-warp(?:\/|\s)/mu);
      expect(source).toMatch(/^COPY\s+package\*\.json\s+\.\/$/mu);
      // Either the whole scripts/ tree, or (slim deps stage) named files from it.
      expect(source).toMatch(/^COPY\s+(?:scripts|scripts\/\S+(?:\s+scripts\/\S+)*)\s+\.\/scripts\/?$/mu);
      expect(source).toMatch(/^COPY\s+patches\s+\.\/patches$/mu);
      expect(source).toMatch(/^COPY\s+\.\s+\.\/?$/mu);
    },
  );

  it('runs the hermetic service with no network and no host mounts', () => {
    const source = readFileSync(join(ROOT, HERMETIC_COMPOSE), 'utf8');

    expect(captureValues(source, /^ {2}([\w-]+):$/gmu)).toEqual(['test']);
    expect(source).toMatch(/^ {4}network_mode: "none"$/mu);
    expect(source).not.toMatch(/^\s+volumes:/mu);
    expect(source).not.toMatch(/^\s+develop:/mu);
  });

  it('fails the slim workspace preparation when any repository under /app keeps a Git remote', () => {
    const dockerfile = readFileSync(join(ROOT, 'docker/Dockerfile.node22-slim'), 'utf8');
    const prepare = readFileSync(join(ROOT, PREPARE_SCRIPT), 'utf8');
    const check = readFileSync(join(ROOT, REMOTE_CHECK_SCRIPT), 'utf8');

    expect(dockerfile.indexOf(`RUN bash ${PREPARE_SCRIPT}`)).toBeGreaterThan(dockerfile.search(/^COPY\s+\.\s+\.\/?$/mu));
    expect(prepare.indexOf(`sh /app/${REMOTE_CHECK_SCRIPT} /app`)).toBeGreaterThan(prepare.indexOf('git init'));
    expect(prepare).toMatch(/^set -euo pipefail$/mu);
    expect(check).toMatch(/find "\$root" /u);
    expect(check).toMatch(/exit 1/u);
    expect(check).toContain(NO_REMOTES_MARKER);
  });

  it('prepares local job containers with the same script as the test image', () => {
    const runner = readFileSync(join(ROOT, 'scripts/RunDockerTestContainer.sh'), 'utf8');

    // Options (the opt-in timing switch) may come between `exec` and the container.
    expect(runner).toMatch(/^\s*docker exec (?:\S+ )?"\$container" bash scripts\/PrepareDockerWorkspace\.sh\b/mu);
  });

  it('keeps project source out of the shared dependency stage', () => {
    const stage = slimDepsStage();

    expect(stage).not.toMatch(/^COPY\s+\.\s+\.\/?$/mu);
    expect(stage).not.toMatch(/^COPY\s+scripts\s/mu);
    expect(stage).not.toMatch(/^COPY\s+(src|bin)\b/mu);
    // test/ contributes only the v20 reader's package manifests, for its npm ci.
    expect(stage.match(/^COPY\s+test\b.*$/gmu)).toEqual([
      'COPY test/fixtures/v20-reader/package*.json ./test/fixtures/v20-reader/',
    ]);
    expect(stage).toContain('RUN npm ci');
  });

  it('hashes exactly the files the shared dependency stage copies', () => {
    const copied = [...slimDepsStage().matchAll(/^COPY\s+(.+)\s+\S+$/gmu)]
      .flatMap((match) => (match[1] ?? '').split(/\s+/u));
    const hashed = readFileSync(join(ROOT, 'scripts/DockerDepsImage.sh'), 'utf8');

    for (const source of copied) {
      const paths = source.endsWith('package*.json')
        ? ['package.json', 'package-lock.json'].map((name) => source.replace('package*.json', name))
        : [source];
      for (const path of paths) {
        // patches/ is listed from the index; the other inputs are named one by one.
        expect(path === 'patches' ? hashed.includes('ls-files -z --cached -- patches') : hashed.includes(path), path).toBe(true);
      }
    }
    expect(hashed).toContain('docker/Dockerfile.node22-slim');
  });

  it('formats repository paths as literal data and propagates discovery failures', () => {
    const script = slimRemoteCheckScript();

    expect(script).not.toMatch(/\bsed\b/u);
    expect(script).not.toMatch(/\|\| true/u);
    expect(script).not.toMatch(/2>\/dev\/null/u);
  });

  it('passes the remote check for an image whose repositories have no remote', () => {
    const app = mkdtempSync(join(tmpdir(), 'hermetic-app-'));
    try {
      git(['init', '-q', app]);
      git(['init', '-q', '--bare', join(app, 'fixtures/plain.git')]);

      const result = runRemoteCheck(app);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(NO_REMOTES_MARKER);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'a bare repository', repository: 'fixtures/origin.git', bare: true },
    { name: 'a working tree whose path holds sed metacharacters', repository: 'fixture|copy&more', bare: false },
    { name: 'a bare repository whose path holds a newline', repository: 'fixtures/origin\ncopy.git', bare: true },
  ])('fails the remote check for $name that keeps a remote', ({ repository, bare }) => {
    const app = mkdtempSync(join(tmpdir(), 'hermetic-app-'));
    try {
      const path = join(app, repository);
      git(['init', '-q', ...(bare ? ['--bare'] : []), path]);
      git([...(bare ? ['--git-dir', path] : ['-C', path]), 'remote', 'add', 'origin', 'https://example.invalid/r.git']);

      const result = runRemoteCheck(app);

      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain(NO_REMOTES_MARKER);
      expect(result.stderr).toContain(`${path}`);
      expect(result.stderr).toContain(': origin');
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it('makes copied source readable to every user whatever the host umask', () => {
    const source = readFileSync(join(ROOT, PREPARE_SCRIPT), 'utf8');
    const normalize = source.search(/^find \/app .*chmod[^\n]*a\+rX/mu);

    expect(normalize).toBeGreaterThanOrEqual(0);
    expect(normalize).toBeLessThan(source.indexOf('npm run build'));
  });

  it('excludes Git metadata and host dependencies at every depth of the Docker context', () => {
    const entries = readFileSync(join(ROOT, '.dockerignore'), 'utf8')
      .split('\n')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith('#'));

    expect(entries).toContain('**/.git');
    expect(entries).toContain('**/node_modules');
  });

  it('retains Markdown source contracts required by the unit suite', () => {
    const entries = readFileSync(join(ROOT, '.dockerignore'), 'utf8')
      .split('\n')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith('#'));

    expect(entries).not.toContain('*.md');
  });

  it('retains Git ignore policy before seeding the image repository', () => {
    const entries = readFileSync(join(ROOT, '.dockerignore'), 'utf8')
      .split('\n')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith('#'));

    expect(entries).not.toContain('.gitignore');
  });

  it('retains no Dockerfile alias whose target is missing or outside the context', () => {
    expect(brokenDockerfileAliases(ROOT)).toEqual([]);
  });

  it.each([
    { name: 'a valid relative alias', link: 'docker/Dockerfile', target: 'Dockerfile.node22-slim', broken: [] },
    { name: 'a valid nested relative alias', link: 'Dockerfile', target: 'docker/Dockerfile.node22-slim', broken: [] },
    { name: 'a nonexistent target', link: 'docker/Dockerfile', target: 'docker/Dockerfile.node22-slim', broken: ['docker/Dockerfile'] },
    { name: 'a target outside the context', link: 'docker/Dockerfile', target: '../../Dockerfile.outside', broken: ['docker/Dockerfile'] },
  ])('judges $name by its link target, not its stored bytes', ({ link, target, broken }) => {
    const root = mkdtempSync(join(tmpdir(), 'docker-alias-'));
    try {
      mkdirSync(join(root, 'docker'));
      writeFileSync(join(root, 'docker/Dockerfile.node22-slim'), 'FROM node:22-slim\n');
      writeFileSync(join(dirname(root), 'Dockerfile.outside'), 'FROM scratch\n');
      symlinkSync(target, join(root, link));

      expect(brokenDockerfileAliases(root)).toEqual(broken);
    } finally {
      rmSync(join(dirname(root), 'Dockerfile.outside'), { force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(DEPENDENCY_INSTALL_DOCKERFILES)(
    '%s disables browser downloads before installing dependencies',
    (path) => {
      const source = readFileSync(join(ROOT, path), 'utf8');
      const skipDownload = source.indexOf('ENV PUPPETEER_SKIP_DOWNLOAD=true');
      const install = dependencyInstallOffset(source);

      expect(skipDownload).toBeGreaterThanOrEqual(0);
      expect(install).toBeGreaterThan(skipDownload);
    },
  );
});

// The guarded runner may point a build at its tracked-files-only copy of the checkout (#1047);
// without the runner the build still falls back to the checkout root.
const RUNNER_CONTEXT = /^\$\{GIT_WARP_DOCKER_CONTEXT:-(?<fallback>[^}]+)\}$/u;

function runnerContextFallback(context: string): string {
  return RUNNER_CONTEXT.exec(context)?.groups?.['fallback'] ?? context;
}

/** Returns the workspace no-remotes check script. */
function slimRemoteCheckScript(): string {
  return readFileSync(join(ROOT, REMOTE_CHECK_SCRIPT), 'utf8');
}

/** Returns the `deps` stage of the slim Dockerfile, up to the stage that adds the checkout. */
function slimDepsStage(): string {
  const source = readFileSync(join(ROOT, 'docker/Dockerfile.node22-slim'), 'utf8');
  const start = source.search(/^FROM node:22-slim AS deps$/mu);
  const end = source.search(/^FROM deps AS test$/mu);
  if (start < 0 || end <= start) throw new Error('slim Dockerfile has no deps stage before its test stage');
  return source.slice(start, end);
}

function runRemoteCheck(app: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('sh', [join(ROOT, REMOTE_CHECK_SCRIPT), app], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function git(args: readonly string[]): void {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], { encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
}

function captureValues(source: string, pattern: RegExp): readonly string[] {
  return Object.freeze(
    [...source.matchAll(pattern)]
      .map((match) => match[1])
      .filter((value): value is string => value !== undefined),
  );
}

function dependencyInstallOffset(source: string): number {
  const offsets = [source.indexOf('RUN npm ci'), source.indexOf('RUN npm install'),
    source.indexOf('RUN bun install')]
    .filter((offset) => offset >= 0);
  return Math.min(...offsets);
}

const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules', 'coverage']);

/** Lists Dockerfile symlinks whose target is missing or escapes the context root. */
function brokenDockerfileAliases(root: string): readonly string[] {
  const broken: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name)) {
        visit(path);
      } else if (entry.isSymbolicLink() && /^Dockerfile(?:\.|$)/u.test(entry.name)) {
        const target = resolve(dirname(path), readlinkSync(path));
        const inside = !relative(root, target).startsWith(`..${sep}`);
        if (!inside || !existsSync(target) || !statSync(target).isFile()) {
          broken.push(relative(root, path));
        }
      }
    }
  };
  visit(root);
  return Object.freeze(broken.sort());
}
