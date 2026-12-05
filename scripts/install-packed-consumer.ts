import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMap, isScalar, type YAMLMap } from 'yaml';

import { formatFailure } from './formatFailure.ts';
import { optionalBooleanField, readMapDocument, requireStringField } from './release-profile.ts';
import { packedConsumerWorkspacePlan, requiredDependencies } from './workspace-release.ts';

type Artifact = { readonly name: string; readonly path: string };
const NPM_TIMEOUT_MS = 120_000;

function npm(cwd: string, args: readonly string[]): void {
  const result = spawnSync('npm', [...args], { cwd, encoding: 'utf8', timeout: NPM_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message ?? result.stderr.trim());
  }
}

function packWorkspace(root: string, parent: string, name: string, index: number): Artifact {
  const directory = join(parent, `workspace-${index + 1}`);
  mkdirSync(directory);
  npm(root, ['pack', '--workspace', name, '--pack-destination', directory]);
  const paths = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tgz'));
  const artifact = paths[0];
  if (paths.length !== 1 || !artifact) {
    throw new Error(`expected one packed tarball for ${name}`);
  }
  return { name, path: join(directory, artifact.name) };
}

function verifyArtifact(consumer: string, packages: YAMLMap, version: string, artifact: Artifact): YAMLMap {
  const location = `node_modules/${artifact.name}`;
  const entry = packages.get(location, true);
  if (!isMap(entry)) {
    throw new Error(`packed consumer did not install ${artifact.name}`);
  }
  const lockedVersion = requireStringField(entry, 'version', `${location}.version`);
  const resolved = requireStringField(entry, 'resolved', `${location}.resolved`);
  if (lockedVersion !== version || !resolved.startsWith('file:')
    || resolve(consumer, resolved.slice('file:'.length)) !== artifact.path
    || optionalBooleanField(entry, 'link', `${location}.link`) === true) {
    throw new Error(`packed consumer did not resolve ${artifact.name}@${version} to its local tarball`);
  }

  const nestedSuffix = `/${location}`;
  const nestedCopies = packages.items.some(({ key }) =>
    isScalar(key) && typeof key.value === 'string' && key.value.endsWith(nestedSuffix));
  if (nestedCopies || !lstatSync(join(consumer, location)).isDirectory()) {
    throw new Error(`packed consumer did not install one independent copy of ${artifact.name}`);
  }
  const manifest = readMapDocument(join(consumer, location, 'package.json'), `${location}/package.json`);
  if (requireStringField(manifest, 'name', `${location}/package.json.name`) !== artifact.name
    || requireStringField(manifest, 'version', `${location}/package.json.version`) !== version) {
    throw new Error(`installed package does not match ${artifact.name}@${version}`);
  }
  return manifest;
}

type WorkspacePlan = ReturnType<typeof packedConsumerWorkspacePlan>;
type WorkspaceEdge = WorkspacePlan['edges'][number];

function matchesEdge(actual: WorkspaceEdge, expected: WorkspaceEdge): boolean {
  return actual.owner === expected.owner && actual.declaredName === expected.declaredName
    && actual.packageName === expected.packageName && actual.spec === expected.spec;
}

function verifyPackedWorkspaceEdges(installed: ReadonlyMap<string, YAMLMap>, plan: WorkspacePlan): void {
  const observed = [...installed].flatMap(([owner, manifest]) => {
    const { runtime, peers } = requiredDependencies(manifest, `packed ${owner}/package.json`);
    return [...runtime, ...peers]
      .filter((edge) => plan.workspaceNames.has(edge.packageName))
      .map((edge) => ({ owner, ...edge }));
  });
  for (const expected of plan.edges) {
    if (!observed.some((actual) => matchesEdge(actual, expected))) {
      throw new Error(`packed ${expected.owner} is missing its exact workspace dependency ${expected.packageName}@${plan.version}`);
    }
  }
  for (const actual of observed) {
    if (!plan.edges.some((expected) => matchesEdge(actual, expected))) {
      throw new Error(`packed ${actual.owner} declares an unplanned workspace dependency ${actual.packageName}@${actual.spec}`);
    }
  }
}

function main(): void {
  const [root, rootTarball, ...tooling] = process.argv.slice(2);
  if (!root || !rootTarball) {
    throw new Error('usage: install-packed-consumer.ts REPOSITORY ROOT_TARBALL [NPM_PACKAGE...]');
  }
  const consumer = process.cwd();
  const plan = packedConsumerWorkspacePlan(root);
  const rootArtifact = { name: plan.rootName, path: resolve(rootTarball) };
  const workspaces = plan.names.map((name, index) => packWorkspace(root, dirname(rootArtifact.path), name, index));
  npm(consumer, ['install', '--no-audit', '--no-fund', rootArtifact.path, ...workspaces.map(({ path }) => path), ...tooling]);

  if (workspaces.length === 0) {
    const manifestPath = `node_modules/${plan.rootName}/package.json`;
    const manifest = readMapDocument(join(consumer, manifestPath), manifestPath);
    verifyPackedWorkspaceEdges(new Map([[plan.rootName, manifest]]), plan);
    return;
  }
  const lock = readMapDocument(join(consumer, 'package-lock.json'), 'packed consumer lockfile');
  const packages = lock.get('packages', true);
  if (!isMap(packages)) {
    throw new Error('packed consumer lockfile does not record the installed packages');
  }
  const installed = new Map([rootArtifact, ...workspaces].map((artifact) =>
    [artifact.name, verifyArtifact(consumer, packages, plan.version, artifact)]));
  verifyPackedWorkspaceEdges(installed, plan);
  console.log(`packed consumer verified ${workspaces.length} workspace tarball(s) at ${plan.version}`);
}

try {
  main();
} catch (error) {
  console.error(`packed consumer: ${formatFailure(error)}`);
  process.exitCode = 1;
}
