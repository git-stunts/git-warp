import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { collectVersionLockstepFailures } from '../../../scripts/release-profile.ts';
import { preflightWorkspacePackages, publishWorkspacePackages } from '../../../scripts/workspace-release.ts';

const VERSION = '20.0.0';
const ORSET = '@git-stunts/warp-orset';
const KERNEL = '@git-stunts/warp-kernel';
const ADAPTERS = '@git-stunts/warp-adapters';
const ROOT = new URL('../../../', import.meta.url);

type Manifest = {
  readonly name: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
};
type CommandResult = {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
};

const fixtureRoots: string[] = [];

afterEach(async () => {
  await Promise.all(fixtureRoots.splice(0).map((root) => rm(root, { recursive: true })));
});

async function fixture(...manifests: readonly Manifest[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'warp-workspace-release-'));
  fixtureRoots.push(root);
  const profile = await readFile(new URL('.continuum/release.yml', ROOT), 'utf8');
  await mkdir(join(root, '.continuum'));
  await writeFile(join(root, '.continuum/release.yml'), profile);
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'workspace-release-fixture',
    type: 'module',
    version: VERSION,
    workspaces: ['packages/*'],
  }));
  await writeFile(join(root, 'package-lock.json'), JSON.stringify({ packages: { '': { version: VERSION } } }));
  await writeFile(join(root, 'jsr.json'), JSON.stringify({ version: VERSION }));
  for (const manifest of manifests) {
    const slug = manifest.name.split('/')[1];
    const directory = join(root, 'packages', String(slug));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify(manifest));
  }
  return root;
}

function success(stdout = ''): CommandResult {
  return { status: 0, stdout, stderr: '' };
}

function fakeRegistry(resolvePublished = true) {
  const published = new Set<string>();
  return vi.fn((program: string, args: readonly string[]): CommandResult => {
    if (program === 'bash') {
      return success('next');
    }
    if (args[0] === 'view') {
      const packageName = args[1]?.replace('@' + VERSION, '') ?? '';
      if (resolvePublished && published.has(packageName)) {
        return success(JSON.stringify(VERSION));
      }
      return { status: 1, stdout: '{"error":{"code":"E404"}}', stderr: '' };
    }
    if (args[0] === 'publish') {
      published.add(args[args.indexOf('--workspace') + 1] ?? '');
    }
    return success();
  });
}

describe('workspace npm release', () => {
  it('dry-runs and checks the package payload only for public workspaces', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    const run = vi.fn(() => success());

    preflightWorkspacePackages(root, VERSION, run);

    expect(run).toHaveBeenCalledExactlyOnceWith('node', [
      'scripts/package-payload/CheckPackagePayload.ts', '--workspace', KERNEL,
    ], root);
  });

  it('dry-runs a real workspace pack and applies its payload ceilings', async () => {
    const root = await fixture({ name: ORSET, version: VERSION });
    const checker = fileURLToPath(new URL('scripts/package-payload/CheckPackagePayload.ts', ROOT));
    const args = [checker, '--workspace', ORSET];
    const accepted = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(accepted.stdout).toContain('package-payload: PASS');

    await writeFile(join(root, 'packages', 'warp-orset', 'large.txt'), 'x'.repeat(4_500_001));
    const refused = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/unpacked size .* exceeds 4500000/u);
  });

  it('does not invoke npm or pack for all-private workspaces', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true });
    const run = vi.fn(() => success());

    preflightWorkspacePackages(root, VERSION, run);
    publishWorkspacePackages(root, VERSION, run);

    expect(run).not.toHaveBeenCalled();
  });

  it('lets matching public and private sources pass the same tag guard', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: false }, { name: KERNEL, version: VERSION, private: true });
    expect(collectVersionLockstepFailures(VERSION, root)).toEqual([]);
  });

  it('refuses a mismatched public workspace through the same CLI entry point as the tag guard', async () => {
    const root = await fixture({ name: ORSET, version: '20.0.1', private: false });
    const scriptsDir = join(root, 'scripts');
    const sharedCli = join(scriptsDir, 'release-profile.ts');
    await mkdir(scriptsDir);
    await copyFile(new URL('scripts/release-profile.ts', ROOT), sharedCli);
    const deps = relative(root, fileURLToPath(new URL('node_modules', ROOT)));
    await symlink(deps, join(root, 'node_modules'), 'dir');

    const guard = await readFile(new URL('scripts/release-guard.sh', ROOT), 'utf8');
    expect(guard).toContain('node scripts/release-profile.ts check-version-lockstep "$TAG_VERSION"');
    const result = spawnSync(process.execPath, [sharedCli, 'check-version-lockstep', VERSION], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe('packages/warp-orset/package.json version 20.0.1 != 20.0.0');
  });

  it.each([{ version: '20.0.1' }, {}])('refuses a bad workspace version before any publication (%j)', async (fields) => {
    const root = await fixture(
      { name: ORSET, version: VERSION },
      { name: KERNEL, ...fields, private: false },
    );
    const run = vi.fn(() => success());

    expect(() => publishWorkspacePackages(root, VERSION, run))
      .toThrow(/packages\/warp-kernel\/package\.json.*version/u);
    expect(run).not.toHaveBeenCalled();
  });

  it('publishes in dependency order and verifies the exact version before advancing', async () => {
    const root = await fixture(
      { name: ADAPTERS, version: VERSION },
      { name: KERNEL, version: VERSION, private: false },
      { name: ORSET, version: VERSION },
    );
    const run = fakeRegistry();

    publishWorkspacePackages(root, VERSION, run);

    expect(run.mock.calls.filter(([program]) => program === 'npm').map(([, args]) => [
      args[0], args[0] === 'publish' ? args[args.indexOf('--workspace') + 1] : args[1],
    ])).toEqual([ORSET, KERNEL, ADAPTERS].flatMap((name) => [
      ['view', name + '@' + VERSION], ['publish', name], ['view', name + '@' + VERSION],
    ]));
    expect(run.mock.calls[1]?.[1]).toEqual(['scripts/compute-npm-dist-tag.sh', VERSION, ORSET]);
    expect(run.mock.calls[2]?.[1]).toContain('next');
  });

  it.each([
    { source: 'package.json', name: 'workspace-release-fixture', dependencies: { [ORSET]: VERSION } },
    { source: 'packages/warp-kernel/package.json', name: KERNEL, dependencies: { [ORSET]: VERSION } },
    { source: 'packages/warp-kernel/package.json', name: KERNEL, dependencies: { orset: 'npm:' + ORSET + '@' + VERSION } },
  ])('refuses a required private workspace dependency from $source using $dependencies', async ({
    source, name, dependencies,
  }) => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    await writeFile(join(root, source), JSON.stringify({
      name, version: VERSION, workspaces: ['packages/*'], dependencies,
    }));
    const run = vi.fn(() => success());

    for (const prepare of [preflightWorkspacePackages, publishWorkspacePackages]) {
      expect(() => prepare(root, VERSION, run)).toThrow(
        source + ' requires private workspace ' + ORSET
      );
    }
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { source: 'package.json', name: 'workspace-release-fixture', peerName: ORSET, peerSpec: VERSION, metadata: {} },
    {
      source: 'packages/warp-kernel/package.json',
      name: KERNEL,
      peerName: 'orset',
      peerSpec: 'npm:' + ORSET + '@' + VERSION,
      metadata: { orset: { optional: false } },
    },
  ])('refuses a mandatory private workspace peer from $source using $peerName', async ({
    source, name, peerName, peerSpec, metadata,
  }) => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    await writeFile(join(root, source), JSON.stringify({
      name, version: VERSION, workspaces: ['packages/*'], peerDependencies: { [peerName]: peerSpec },
      peerDependenciesMeta: metadata,
    }));
    const run = vi.fn(() => success());

    for (const prepare of [preflightWorkspacePackages, publishWorkspacePackages]) {
      expect(() => prepare(root, VERSION, run)).toThrow(
        source + ' requires private workspace ' + ORSET + ' as a peer'
      );
    }
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { peerName: ORSET, peerSpec: VERSION },
    { peerName: 'orset', peerSpec: 'npm:' + ORSET + '@' + VERSION },
  ])('allows an optional private workspace peer declared as $peerName', async ({ peerName, peerSpec }) => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    await writeFile(join(root, 'packages/warp-kernel/package.json'), JSON.stringify({
      name: KERNEL, version: VERSION, peerDependencies: { [peerName]: peerSpec },
      peerDependenciesMeta: { [peerName]: { optional: true } },
    }));
    const pack = vi.fn(() => success());
    const registry = fakeRegistry();

    preflightWorkspacePackages(root, VERSION, pack);
    publishWorkspacePackages(root, VERSION, registry);

    expect(pack).toHaveBeenCalledExactlyOnceWith('node', [
      'scripts/package-payload/CheckPackagePayload.ts', '--workspace', KERNEL,
    ], root);
    expect(registry.mock.calls.every(([, args]) => !args.join(' ').includes(ORSET))).toBe(true);
  });

  it('excludes optional overrides and dev-only references from the private dependency guard', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    await writeFile(join(root, 'packages/warp-kernel/package.json'), JSON.stringify({
      name: KERNEL,
      version: VERSION,
      dependencies: { [ORSET]: VERSION },
      optionalDependencies: { [ORSET]: VERSION },
    }));
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'workspace-release-fixture', version: VERSION, workspaces: ['packages/*'], devDependencies: { [ORSET]: VERSION },
    }));
    const run = vi.fn(() => success());

    preflightWorkspacePackages(root, VERSION, run);

    expect(run).toHaveBeenCalledExactlyOnceWith('node', [
      'scripts/package-payload/CheckPackagePayload.ts', '--workspace', KERNEL,
    ], root);
  });

  it('keeps a compatible public dependency range outside the root packed-consumer closure', async () => {
    const root = await fixture(
      { name: ORSET, version: VERSION },
      { name: KERNEL, version: VERSION, dependencies: { [ORSET]: '^' + VERSION } },
    );
    const preflight = vi.fn(() => success());
    const release = fakeRegistry();

    preflightWorkspacePackages(root, VERSION, preflight);
    publishWorkspacePackages(root, VERSION, release);

    expect(preflight).toHaveBeenCalledTimes(2);
    const published = release.mock.calls.filter(([, args]) => args[0] === 'publish');
    expect(published.map(([, args]) => args[args.indexOf('--workspace') + 1])).toEqual([ORSET, KERNEL]);
  });

  it.each([
    { target: '@git-stunts/unrelated-fixture', order: [ORSET, KERNEL, ADAPTERS] },
    { target: ADAPTERS, order: [ADAPTERS, ORSET, KERNEL] },
  ])('orders effective optional override targeting $target', async ({ target, order }) => {
    const root = await fixture(
      {
        name: ORSET,
        version: VERSION,
        dependencies: { [KERNEL]: VERSION },
        optionalDependencies: { [KERNEL]: 'npm:' + target + '@' + VERSION },
      },
      { name: KERNEL, version: VERSION, dependencies: { [ORSET]: VERSION } },
      { name: ADAPTERS, version: VERSION },
    );
    const preflight = vi.fn((_program: string, _args: readonly string[]) => success());
    const release = fakeRegistry();

    preflightWorkspacePackages(root, VERSION, preflight);
    publishWorkspacePackages(root, VERSION, release);

    expect(preflight.mock.calls.map(([, args]) => args[2])).toEqual(order);
    const published = release.mock.calls.filter(([, args]) => args[0] === 'publish');
    expect(published.map(([, args]) => args[args.indexOf('--workspace') + 1])).toEqual(order);
  });

  it('orders other public packages by declared dependencies and detects cycles before npm', async () => {
    const extra = '@git-stunts/warp-extra';
    const kernelNeedsExtra = { name: KERNEL, version: VERSION, dependencies: { [extra]: VERSION } };
    const valid = await fixture(kernelNeedsExtra, { name: extra, version: VERSION });
    const run = fakeRegistry();
    publishWorkspacePackages(valid, VERSION, run);
    const published = run.mock.calls.filter(([, args]) => args[0] === 'publish');
    expect(published.map(([, args]) => args[args.indexOf('--workspace') + 1])).toEqual([extra, KERNEL]);

    const cyclic = await fixture(
      kernelNeedsExtra, { name: extra, version: VERSION, dependencies: { [KERNEL]: VERSION } },
    );
    const noCalls = vi.fn(() => success());
    expect(() => publishWorkspacePackages(cyclic, VERSION, noCalls)).toThrow(/workspace dependency cycle/u);
    expect(noCalls).not.toHaveBeenCalled();
  });

  it('refuses the publish job when a workspace version fails to resolve after publishing', async () => {
    const root = await fixture({ name: ORSET, version: VERSION }, { name: KERNEL, version: VERSION });
    const run = fakeRegistry(false);

    expect(() => publishWorkspacePackages(root, VERSION, run))
      .toThrow(/warp-orset.*20\.0\.0.*registry/u);
    expect(run.mock.calls.every(([, args]) => !args.join(' ').includes(KERNEL))).toBe(true);
  });

  it('skips an exact published version on rerun and refuses an unreadable registry', async () => {
    const root = await fixture({ name: ORSET, version: VERSION });
    const visible = vi.fn(() => success(JSON.stringify(VERSION)));
    publishWorkspacePackages(root, VERSION, visible);
    expect(visible).toHaveBeenCalledExactlyOnceWith('npm', [
      'view', ORSET + '@' + VERSION, 'version', '--json', '--prefer-online', '--registry=https://registry.npmjs.org',
    ], root);

    const unavailable = vi.fn(() => ({ status: 1, stdout: '{"error":{"code":"E503"}}', stderr: 'fixture offline' }));
    expect(() => publishWorkspacePackages(root, VERSION, unavailable)).toThrow(/fixture offline/u);
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it('propagates a failed payload check', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: false });
    const run = vi.fn(() => ({ status: 1, stdout: '', stderr: 'fixture payload exceeds limit' }));

    expect(() => preflightWorkspacePackages(root, VERSION, run)).toThrow(/fixture payload exceeds limit/u);
  });

  it('runs the workspace gate before the root publish step', async () => {
    const workflow = await readFile(new URL('.github/workflows/release.yml', ROOT), 'utf8');
    const preflight = await readFile(new URL('scripts/release-preflight.sh', ROOT), 'utf8');
    const workspaceGate = workflow.indexOf('id: npm_workspaces');
    const rootPublish = workflow.indexOf('id: npm_publish');

    expect(workspaceGate).toBeGreaterThan(-1);
    expect(rootPublish).toBeGreaterThan(workspaceGate);
    expect(workflow.slice(rootPublish)).toContain("steps.npm_workspaces.outcome == 'success'");
    expect(preflight).toContain('workspace-release.ts preflight');
  });
});
