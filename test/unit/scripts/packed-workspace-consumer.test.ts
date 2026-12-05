import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);
const COMMAND = fileURLToPath(new URL('scripts/install-packed-consumer.ts', ROOT));
const VERSION = '21.2.0';
const APP = '@git-stunts/smoke-root-519';
const KERNEL = '@git-stunts/smoke-kernel-519';
const ORSET = '@git-stunts/smoke-orset-519';
const scratchRoots: string[] = [];

type Manifest = {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly workspaces?: readonly string[];
  readonly scripts?: Readonly<Record<string, string>>;
};

afterEach(() => {
  for (const root of scratchRoots.splice(0)) {
    rmSync(root, { recursive: true });
  }
});

function writePackage(directory: string, fields: Manifest, js: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    version: VERSION,
    main: 'index.cjs',
    files: ['index.cjs'],
    ...fields,
  }));
  if (fields.scripts?.['prepack']) {
    writeFileSync(join(directory, 'build.cjs'), `require('node:fs').writeFileSync('index.cjs', ${JSON.stringify(js)});`);
  } else {
    writeFileSync(join(directory, 'index.cjs'), js);
  }
}

function packedFixture({
  workspaceConsumer = true, includeOrsetAtRoot = false, kernelAlias,
}: { readonly workspaceConsumer?: boolean; readonly includeOrsetAtRoot?: boolean; readonly kernelAlias?: string } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'git-warp-packed-workspaces-'));
  scratchRoots.push(scratch);
  const repository = join(scratch, 'repo');
  const artifacts = join(scratch, 'pack');
  const consumer = join(scratch, 'external-consumer');
  mkdirSync(artifacts);
  mkdirSync(consumer);
  const installName = kernelAlias ?? KERNEL;
  const spec = kernelAlias ? `npm:${KERNEL}@${VERSION}` : VERSION;
  writePackage(repository, {
    name: APP,
    workspaces: ['packages/*'],
    ...(workspaceConsumer ? {
      dependencies: includeOrsetAtRoot ? { [installName]: spec, [ORSET]: VERSION } : { [installName]: spec },
    } : {}),
  }, workspaceConsumer ? `module.exports = require('${installName}');` : 'module.exports = "root-only";');
  writePackage(join(repository, 'packages/orset'), {
    name: ORSET, scripts: { prepack: 'node build.cjs' },
  }, 'module.exports = "workspace-orset";');
  writePackage(join(repository, 'packages/kernel'), {
    name: KERNEL, dependencies: { [ORSET]: VERSION },
  }, `module.exports = require('${ORSET}');`);
  mkdirSync(join(repository, '.continuum'));
  writeFileSync(join(repository, '.continuum/release.yml'), [
    'schema: 1',
    'version_sources:',
    '  - { path: package.json, type: json, field: version }',
    '  - { path: "packages/*/package.json", type: json, field: version, required: true }',
    'docs:',
    '  changelog: CHANGELOG.md',
    '  front_door: README.md',
    '  architecture: ARCHITECTURE.md',
    '  learning_index: docs/topics/README.md',
    '  learning_topics: docs/topics/',
    '  operations: docs/operations/README.md',
    '  contributor: [README.md]',
    '',
  ].join('\n'));
  writeFileSync(join(consumer, 'package.json'), '{"name":"clean-test-consumer","version":"1.0.0","private":true}');
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', artifacts], {
    cwd: repository, encoding: 'utf8',
  });
  expect(pack.status, pack.stderr).toBe(0);
  return {
    scratch, repository, consumer,
    tarball: join(artifacts, `git-stunts-smoke-root-519-${VERSION}.tgz`),
  };
}

function install(fixture: ReturnType<typeof packedFixture>, interceptPack = false) {
  const shim = join(fixture.scratch, 'shim');
  mkdirSync(shim);
  if (interceptPack) {
    const npm = join(shim, 'npm');
    writeFileSync(npm, `#!/bin/sh
if [ "$1" = "pack" ]; then
  for arg do [ "$arg" != "${ORSET}" ] || exit 0; done
fi
PATH="${'$'}{PATH#*:}"
export PATH
exec npm "$@"
`);
    chmodSync(npm, 0o755);
  }
  return spawnSync('env', [
    'npm_config_offline=true',
    `npm_config_cache=${join(fixture.scratch, 'npm-cache')}`,
    'sh', '-c', 'PATH="$1:$PATH"; export PATH; shift; exec "$@"',
    'packed-consumer', shim, process.execPath, COMMAND, fixture.repository, fixture.tarball,
  ], { cwd: fixture.consumer, encoding: 'utf8' });
}

describe('prepublication packed npm consumer', () => {

  it('uses the same installer in the CI and release preflight smoke entry points', () => {
    const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
    expect(read('.github/workflows/ci.yml')).toContain('bash scripts/smoke-packed-artifact.sh');
    expect(read('.github/workflows/ci.yml')).toContain('npm run test:sdk-fixture');
    expect(read('package.json')).toContain('scripts/smoke-generated-sdk.sh');
    expect(read('scripts/release-preflight.sh')).toContain('bash scripts/smoke-packed-artifact.sh --prepared-artifacts');
    for (const script of ['smoke-packed-artifact.sh', 'smoke-generated-sdk.sh']) {
      expect(read(`scripts/${script}`)).toContain('node "$ROOT/scripts/install-packed-consumer.ts" "$ROOT" "$TARBALL_PATH"');
    }
  });

  it('installs and imports a root→kernel→ORSet chain from exact prepared local tarballs', () => {
    const fixture = packedFixture();
    const result = install(fixture);
    expect(result.status, result.stderr).toBe(0);
    const imported = spawnSync(process.execPath, ['-p', `require('${APP}')`], {
      cwd: fixture.consumer, encoding: 'utf8',
    });
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout.trim()).toBe('workspace-orset');
  });

  it('installs a first-public exact workspace alias from its local tarball', () => {
    const fixture = packedFixture({ kernelAlias: 'workspace.engine' });
    const result = install(fixture);
    expect(result.status, result.stderr).toBe(0);
    const imported = spawnSync(process.execPath, ['-p', `require('${APP}')`], {
      cwd: fixture.consumer, encoding: 'utf8',
    });
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout.trim()).toBe('workspace-orset');
    expect(existsSync(join(fixture.consumer, 'node_modules', KERNEL))).toBe(false);
  });

  it('refuses an install alias required for two different workspace packages', () => {
    const conflictedAlias = 'workspace.engine';
    const fixture = packedFixture({ kernelAlias: conflictedAlias });
    writePackage(join(fixture.repository, 'packages/kernel'), {
      name: KERNEL, dependencies: { [conflictedAlias]: `npm:${ORSET}@${VERSION}` },
    }, `module.exports = require('${conflictedAlias}');`);

    const result = install(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`workspace install name ${conflictedAlias} refers to both ${KERNEL} and ${ORSET}`);
  });

  it('refuses when a workspace lifecycle strips a required dependency from its tarball', () => {
    const fixture = packedFixture();
    const kernel = join(fixture.repository, 'packages/kernel');
    writePackage(kernel, {
      name: KERNEL,
      dependencies: { [ORSET]: VERSION },
      scripts: { prepack: 'node build.cjs' },
    }, '');
    writeFileSync(join(kernel, 'build.cjs'), [
      "const fs = require('node:fs');",
      "const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));",
      'delete manifest.dependencies;',
      "fs.writeFileSync('package.json', JSON.stringify(manifest));",
      `fs.writeFileSync('index.cjs', ${JSON.stringify(`module.exports = require('${ORSET}');`)});`,
    ].join('\n'));

    const result = install(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`packed ${KERNEL} is missing its exact workspace dependency ${ORSET}@${VERSION}`);
  });

  it('refuses when a workspace lifecycle adds an undeclared required workspace edge', () => {
    const fixture = packedFixture({ includeOrsetAtRoot: true });
    const kernel = join(fixture.repository, 'packages/kernel');
    writePackage(kernel, { name: KERNEL, scripts: { prepack: 'node build.cjs' } }, '');
    writeFileSync(join(kernel, 'build.cjs'), [
      "const fs = require('node:fs');",
      "const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));",
      `manifest.dependencies = ${JSON.stringify({ [ORSET]: VERSION })};`,
      "fs.writeFileSync('package.json', JSON.stringify(manifest));",
      `fs.writeFileSync('index.cjs', ${JSON.stringify(`module.exports = require('${ORSET}');`)});`,
    ].join('\n'));

    const result = install(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`packed ${KERNEL} declares an unplanned workspace dependency ${ORSET}@${VERSION}`);
  });

  it('refuses before install if a required workspace yields no tarball', () => {
    const result = install(packedFixture(), true);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`expected one packed tarball for ${ORSET}`);
  });

  it('leaves the root-only consumer install unseeded even if public workspaces exist', () => {
    const result = install(packedFixture({ workspaceConsumer: false }), true);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('workspace tarball');
  });
});
