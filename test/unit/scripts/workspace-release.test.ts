import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const VERSION = '20.0.0';
const ORSET = '@git-stunts/warp-orset';
const KERNEL = '@git-stunts/warp-kernel';
const ADAPTERS = '@git-stunts/warp-adapters';
const ROOT = new URL('../../../', import.meta.url);

type Manifest = {
  readonly name: string;
  readonly version?: string;
  readonly private?: boolean;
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
  await writeFile(join(root, 'package.json'), JSON.stringify({ version: VERSION }));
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
  return vi.fn((_program: string, args: readonly string[]): CommandResult => {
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
  // Import via URL so this test can record the failure before the CLI exists.
  const loadRelease = async () => await import(new URL('scripts/workspace-release.ts', ROOT).href);

  it('dry-runs and checks the package payload only for public workspaces', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true }, { name: KERNEL, version: VERSION });
    const run = vi.fn(() => success());
    const { preflightWorkspacePackages } = await loadRelease();

    preflightWorkspacePackages(root, VERSION, run);

    expect(run).toHaveBeenCalledExactlyOnceWith('node', [
      'scripts/package-payload/CheckPackagePayload.ts', '--workspace', KERNEL,
    ], root);
  });

  it('does not invoke npm or pack for all-private workspaces', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: true });
    const run = vi.fn(() => success());
    const { preflightWorkspacePackages, publishWorkspacePackages } = await loadRelease();

    preflightWorkspacePackages(root, VERSION, run);
    publishWorkspacePackages(root, VERSION, 'latest', run);

    expect(run).not.toHaveBeenCalled();
  });

  it('lets matching public and private sources pass the same tag guard', async () => {
    const { collectVersionLockstepFailures } = await import('../../../scripts/release-profile.ts');
    const root = await fixture({ name: ORSET, version: VERSION, private: false }, { name: KERNEL, version: VERSION, private: true });
    expect(collectVersionLockstepFailures(VERSION, root)).toEqual([]);
  });

  it.each([{ version: '20.0.1' }, {}])('refuses a bad workspace version before any publication (%j)', async (fields) => {
    const root = await fixture(
      { name: ORSET, version: VERSION },
      { name: KERNEL, ...fields, private: false },
    );
    const run = vi.fn(() => success());
    const { publishWorkspacePackages } = await loadRelease();

    expect(() => publishWorkspacePackages(root, VERSION, 'latest', run))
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
    const { publishWorkspacePackages } = await loadRelease();

    publishWorkspacePackages(root, VERSION, 'next', run);

    expect(run.mock.calls.map(([, args]) => [
      args[0], args[0] === 'publish' ? args[args.indexOf('--workspace') + 1] : args[1],
    ])).toEqual([ORSET, KERNEL, ADAPTERS].flatMap((name) => [
      ['view', name + '@' + VERSION], ['publish', name], ['view', name + '@' + VERSION],
    ]));
    expect(run.mock.calls[1]?.[1]).toContain('next');
  });

  it('refuses the publish job when a workspace version fails to resolve after publishing', async () => {
    const root = await fixture({ name: ORSET, version: VERSION }, { name: KERNEL, version: VERSION });
    const run = fakeRegistry(false);
    const { publishWorkspacePackages } = await loadRelease();

    expect(() => publishWorkspacePackages(root, VERSION, 'latest', run))
      .toThrow(/warp-orset.*20\.0\.0.*registry/u);
    expect(run.mock.calls.every(([, args]) => !args.join(' ').includes(KERNEL))).toBe(true);
  });

  it('propagates a failed payload check', async () => {
    const root = await fixture({ name: ORSET, version: VERSION, private: false });
    const run = vi.fn(() => ({ status: 1, stdout: '', stderr: 'fixture payload exceeds limit' }));
    const { preflightWorkspacePackages } = await loadRelease();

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
