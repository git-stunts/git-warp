import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMap, isScalar, YAMLMap } from 'yaml';

import { formatFailure } from './formatFailure.ts';
import { optionalBooleanField, readMapDocument, requireStringField } from './release-profile.ts';
import { packedConsumerWorkspacePlan, requiredDependencies } from './workspace-release.ts';

type Artifact = { readonly name: string; readonly path: string };
type WorkspacePlan = ReturnType<typeof packedConsumerWorkspacePlan>;
type WorkspaceEdge = WorkspacePlan['edges'][number];
type PlannedInstall = { readonly installName: string; readonly artifact: Artifact };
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

function plannedInstallNames(plan: WorkspacePlan, tooling: readonly string[]): ReadonlyMap<string, string> {
  const targets = new Map([[plan.rootName, plan.rootName]]);
  for (const { declaredName, packageName } of plan.edges) {
    const previous = targets.get(declaredName);
    if (previous !== undefined && previous !== packageName) {
      throw new Error(`workspace install name ${declaredName} refers to both ${previous} and ${packageName}`);
    }
    if (declaredName !== packageName
      && tooling.some((spec) => spec === declaredName || spec.startsWith(`${declaredName}@`))) {
      throw new Error(`workspace install alias ${declaredName} conflicts with packed consumer tooling`);
    }
    targets.set(declaredName, packageName);
  }
  return targets;
}

function seedLocalAliases(consumer: string, installs: readonly PlannedInstall[]): void {
  const aliases = installs.filter(({ installName, artifact }) => installName !== artifact.name);
  if (aliases.length === 0) {
    return;
  }
  const path = join(consumer, 'package.json');
  const manifest = readMapDocument(path, 'packed consumer package.json');
  const existing = manifest.get('dependencies', true);
  if (existing !== undefined && !isMap(existing)) {
    throw new Error('packed consumer dependencies must be a package-name map');
  }
  const dependencies = existing ?? new YAMLMap();
  for (const { installName, artifact } of aliases) {
    if (dependencies.has(installName)) {
      throw new Error(`workspace install alias ${installName} is already declared by the packed consumer`);
    }
    dependencies.set(installName, `file:${artifact.path}`);
  }
  manifest.set('dependencies', dependencies);
  writeFileSync(path, JSON.stringify(manifest));
}

function verifyArtifact(
  consumer: string, packages: YAMLMap, version: string, { installName, artifact }: PlannedInstall
): YAMLMap {
  const location = `node_modules/${installName}`;
  const entry = packages.get(location, true);
  if (!isMap(entry)) {
    throw new Error(`packed consumer did not install ${artifact.name} at ${location}`);
  }
  const lockedVersion = requireStringField(entry, 'version', `${location}.version`);
  const resolved = requireStringField(entry, 'resolved', `${location}.resolved`);
  if (lockedVersion !== version || !resolved.startsWith('file:')
    || (installName !== artifact.name && requireStringField(entry, 'name', `${location}.name`) !== artifact.name)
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

function matchesEdge(actual: WorkspaceEdge, expected: WorkspaceEdge): boolean {
  return actual.owner === expected.owner && actual.declaredName === expected.declaredName
    && actual.packageName === expected.packageName && actual.spec === expected.spec;
}

function verifyPackedWorkspaceEdges(owner: string, manifest: YAMLMap, plan: WorkspacePlan): void {
  const { runtime, peers } = requiredDependencies(manifest, `packed ${owner}/package.json`);
  const observed = [...runtime, ...peers]
    .filter((edge) => plan.workspaceNames.has(edge.packageName))
    .map((edge) => ({ owner, ...edge }));
  const expected = plan.edges.filter((edge) => edge.owner === owner);
  for (const edge of expected) {
    if (!observed.some((actual) => matchesEdge(actual, edge))) {
      throw new Error(`packed ${owner} is missing its exact workspace dependency ${edge.packageName}@${plan.version}`);
    }
  }
  for (const actual of observed) {
    if (!expected.some((edge) => matchesEdge(actual, edge))) {
      throw new Error(`packed ${owner} declares an unplanned workspace dependency ${actual.packageName}@${actual.spec}`);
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
  const installTargets = plannedInstallNames(plan, tooling);
  const workspaces = plan.names.map((name, index) => packWorkspace(root, dirname(rootArtifact.path), name, index));
  const artifacts = new Map([rootArtifact, ...workspaces].map((artifact) => [artifact.name, artifact]));
  const installs = Array.from(installTargets, ([installName, packageName]) => {
    const artifact = artifacts.get(packageName);
    if (!artifact) {
      throw new Error(`missing workspace tarball for ${packageName}`);
    }
    return { installName, artifact };
  });
  seedLocalAliases(consumer, installs);
  const direct = workspaces.filter(({ name }) => installTargets.get(name) === name);
  npm(consumer, ['install', '--no-audit', '--no-fund', rootArtifact.path, ...direct.map(({ path }) => path), ...tooling]);

  if (workspaces.length === 0) {
    const manifestPath = `node_modules/${plan.rootName}/package.json`;
    const manifest = readMapDocument(join(consumer, manifestPath), manifestPath);
    verifyPackedWorkspaceEdges(plan.rootName, manifest, plan);
    return;
  }
  const lock = readMapDocument(join(consumer, 'package-lock.json'), 'packed consumer lockfile');
  const packages = lock.get('packages', true);
  if (!isMap(packages)) {
    throw new Error('packed consumer lockfile does not record the installed packages');
  }
  for (const install of installs) {
    const manifest = verifyArtifact(consumer, packages, plan.version, install);
    verifyPackedWorkspaceEdges(install.artifact.name, manifest, plan);
  }
  console.log(`packed consumer verified ${workspaces.length} workspace tarball(s) at ${plan.version}`);
}

try {
  main();
} catch (error) {
  console.error(`packed consumer: ${formatFailure(error)}`);
  process.exitCode = 1;
}
