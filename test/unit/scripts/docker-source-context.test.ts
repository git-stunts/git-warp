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

const TEST_DOCKERFILES = Object.freeze([
  'docker/Dockerfile.node22',
  'docker/Dockerfile.node22-slim',
  'docker/Dockerfile.bun',
  'docker/Dockerfile.deno',
]);

/** The runtime images whose tests run as an unprivileged user that owns `/app`. */
const UNPRIVILEGED_RUNTIME_IMAGES = Object.freeze([
  Object.freeze({ path: 'docker/Dockerfile.bun', user: 'warp' }),
  Object.freeze({ path: 'docker/Dockerfile.deno', user: 'deno' }),
]);

/** A `COPY` may name the owner of what it copies; the source and destination rules stay the same. */
const OWNER_FLAG = String.raw`(?:--chown=[\w-]+:[\w-]+\s+)?`;
const APP_WORKDIR = '\nWORKDIR /app\n';
const OWNERSHIP_MARKER = '[ownership] verified:';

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

      expect(source).not.toMatch(/^COPY\s+(?:--\S+\s+)*git-warp(?:\/|\s)/mu);
      expect(source).toMatch(new RegExp(String.raw`^COPY\s+${OWNER_FLAG}package\*\.json\s+\.\/$`, 'mu'));
      if (path === 'docker/Dockerfile.node22-slim') {
        expect(source).toMatch(/^COPY\s+scripts\/TrailerCodecDeclarationInstaller\.ts\s+scripts\/setup-hooks\.ts\s+\.\/scripts\/$/mu);
      } else {
        expect(source).toMatch(new RegExp(String.raw`^COPY\s+${OWNER_FLAG}scripts\s+\.\/scripts$`, 'mu'));
      }
      expect(source).toMatch(new RegExp(String.raw`^COPY\s+${OWNER_FLAG}patches\s+\.\/patches$`, 'mu'));
      expect(source).toMatch(new RegExp(String.raw`^COPY\s+${OWNER_FLAG}\.\s+\.\/?$`, 'mu'));
    },
  );

  // Oracle: CI run 50962246833, measured 2026-12-22. `RUN chown -R <user> /app` took 21 s in
  // each image and wrote node_modules into a second layer, so the image export took 33 to 40 s.
  // The contract is unchanged: the unprivileged test user owns everything under /app. The user
  // must own /app before anything is copied, each COPY into /app must name the user, and each
  // RUN after that must run as the user, so no file under /app is ever owned by root. The last
  // build step checks the result, so a later edit that breaks the rule fails the build.
  it.each(UNPRIVILEGED_RUNTIME_IMAGES)(
    '$path gives /app to $user as files arrive, without a recursive chown of /app',
    ({ path, user }) => {
      const source = readFileSync(join(ROOT, path), 'utf8');
      const workdir = source.lastIndexOf(APP_WORKDIR);
      const beforeApp = source.slice(0, workdir);
      const inApp = source.slice(workdir + APP_WORKDIR.length);
      const copies = captureValues(inApp, /^(COPY\s[^\n]*)$/gmu);
      const switchUser = inApp.indexOf(`USER ${user}\n`);

      expect(workdir).toBeGreaterThanOrEqual(0);
      expect(source).not.toMatch(/chown\s+-R[^\n]*\s\/app(?:\s|$)/mu);
      expect(beforeApp).toMatch(new RegExp(String.raw`chown ${user}:${user} \/app$`, 'mu'));
      expect(copies.length).toBeGreaterThan(0);
      for (const copy of copies) {
        expect(copy).toMatch(new RegExp(String.raw`^COPY --chown=${user}:${user} `, 'u'));
      }
      expect(switchUser).toBeGreaterThanOrEqual(0);
      expect(switchUser).toBeLessThan(inApp.search(/^RUN /mu));
      expect(inApp.slice(switchUser + 1)).not.toMatch(/^USER /mu);
      expect(source.slice(source.lastIndexOf('\nRUN '))).toContain(OWNERSHIP_MARKER);
    },
  );

  it.each(UNPRIVILEGED_RUNTIME_IMAGES)(
    '$path passes its ownership check when one user and group own every path under /app',
    (image) => {
      const app = ownedAppFixture();
      try {
        const { uid, gid } = statSync(app);

        const result = runOwnershipCheck(image, app, { user: uid, group: gid });

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(OWNERSHIP_MARKER);
      } finally {
        rmSync(app, { recursive: true, force: true });
      }
    },
  );

  it.each(UNPRIVILEGED_RUNTIME_IMAGES.flatMap((image) => [
    Object.freeze({ image, path: image.path, foreign: 'user', userOffset: 1, groupOffset: 0 }),
    Object.freeze({ image, path: image.path, foreign: 'group', userOffset: 0, groupOffset: 1 }),
  ]))(
    '$path fails its ownership check and names the path when another $foreign owns it',
    ({ image, userOffset, groupOffset }) => {
      const app = ownedAppFixture();
      try {
        const { uid, gid } = statSync(app);

        const result = runOwnershipCheck(image, app, { user: uid + userOffset, group: gid + groupOffset });

        expect(result.status).not.toBe(0);
        expect(result.stdout).not.toContain(OWNERSHIP_MARKER);
        expect(result.stderr).toContain(app);
      } finally {
        rmSync(app, { recursive: true, force: true });
      }
    },
  );

  it('runs the hermetic service with no network and no host mounts', () => {
    const source = readFileSync(join(ROOT, HERMETIC_COMPOSE), 'utf8');

    expect(captureValues(source, /^ {2}([\w-]+):$/gmu)).toEqual(['test']);
    expect(source).toMatch(/^ {4}network_mode: "none"$/mu);
    expect(source).not.toMatch(/^\s+volumes:/mu);
    expect(source).not.toMatch(/^\s+develop:/mu);
  });

  it('fails the slim image build when any repository under /app keeps a Git remote', () => {
    const source = readFileSync(join(ROOT, 'docker/Dockerfile.node22-slim'), 'utf8');
    const seed = source.indexOf('RUN git init');
    const check = source.indexOf(NO_REMOTES_MARKER);

    expect(seed).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(seed);
    expect(source.slice(seed, check)).toMatch(/find \/app /u);
    expect(source.slice(seed, check)).toMatch(/exit 1/u);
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
    const source = readFileSync(join(ROOT, 'docker/Dockerfile.node22-slim'), 'utf8');
    const copy = source.search(/^COPY\s+\.\s+\.\/?$/mu);
    const normalize = source.search(/^RUN .*chmod[^\n]*a\+rX/mu);

    expect(copy).toBeGreaterThanOrEqual(0);
    expect(normalize).toBeGreaterThan(copy);
    expect(normalize).toBeLessThan(source.indexOf('RUN npm run build'));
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

/** Returns the RUN step that prints `marker` as one shell script, continuations joined. */
function runStepScript(dockerfile: string, marker: string): string {
  const source = readFileSync(join(ROOT, dockerfile), 'utf8');
  const step = source.split(/\n(?=\S)/u).find((block) => block.includes(marker));
  if (step === undefined || !step.startsWith('RUN ')) {
    throw new Error(`${dockerfile} has no RUN step that prints ${marker}`);
  }
  return step.slice('RUN '.length).replace(/\\\n/gu, '');
}

/** Returns the slim image's no-remotes RUN step as one shell script, continuations joined. */
function slimRemoteCheckScript(): string {
  return runStepScript('docker/Dockerfile.node22-slim', NO_REMOTES_MARKER);
}

function runRemoteCheck(app: string): { status: number | null; stdout: string; stderr: string } {
  const script = slimRemoteCheckScript().replaceAll('/app', app);
  const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Makes a directory tree that stands in for an image's /app. One user and group own all of it. */
function ownedAppFixture(): string {
  const app = mkdtempSync(join(tmpdir(), 'owned-app-'));
  mkdirSync(join(app, 'node_modules/package'), { recursive: true });
  writeFileSync(join(app, 'node_modules/package/index.js'), '');
  return app;
}

/**
 * Runs an image's ownership check against `app`, with `owner` in place of the image's user.
 * `find` reads a number as a user or group ID, so the check needs no account of that name.
 */
function runOwnershipCheck(
  image: { readonly path: string; readonly user: string },
  app: string,
  owner: { readonly user: number; readonly group: number },
): { status: number | null; stdout: string; stderr: string } {
  const script = runStepScript(image.path, OWNERSHIP_MARKER)
    .replaceAll('/app', app)
    .replaceAll(`-user ${image.user}`, `-user ${owner.user}`)
    .replaceAll(`-group ${image.user}`, `-group ${owner.group}`);
  const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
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
