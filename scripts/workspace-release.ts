import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isMap, isScalar, type YAMLMap } from 'yaml';

import NpmRegistryProbeDecoder from '../src/infrastructure/adapters/NpmRegistryProbeDecoder.ts';
import { formatFailure } from './formatFailure.ts';
import {
  collectVersionLockstepFailures,
  expandVersionSourcePaths,
  loadReleaseProfile,
  optionalBooleanField,
  readMapDocument,
  requireStringField,
} from './release-profile.ts';

const WORKSPACE_MANIFESTS = 'packages/*/package.json';
const PREFERRED_PACKAGE_ORDER = Object.freeze([
  '@git-stunts/warp-orset',
  '@git-stunts/warp-kernel',
  '@git-stunts/warp-adapters',
]);
const REQUIRED_DEPENDENCIES = 'dependencies';
const OPTIONAL_DEPENDENCIES = 'optionalDependencies';
const PEER_DEPENDENCIES = 'peerDependencies';
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const NPM_REGISTRY = '--registry=https://registry.npmjs.org';
const COMMAND_TIMEOUT_MS = 120_000;

type CommandResult = {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
};
type ReleaseCommand = (program: 'node' | 'npm' | 'bash', args: readonly string[], cwd: string) => CommandResult;

function publicWorkspaces(root: string, version: string): readonly string[] {
  const failures = collectVersionLockstepFailures(version, root);
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }

  const packages = new Map<string, readonly string[]>();
  const workspaceNames = new Set<string>();
  const privateNames = new Set<string>();
  const rootPath = 'package.json';
  const rootManifest = readMapDocument(join(root, rootPath), rootPath);
  const publicManifests: { readonly path: string; readonly manifest: YAMLMap }[] = [];
  if (optionalBooleanField(rootManifest, 'private', `${rootPath}.private`) !== true) {
    publicManifests.push({ path: rootPath, manifest: rootManifest });
  }

  for (const path of workspaceManifestPaths(root)) {
    const manifest = readMapDocument(join(root, path), path);
    const name = requireStringField(manifest, 'name', `${path}.name`);
    if (!NPM_NAME.test(name) || workspaceNames.has(name)) {
      throw new Error(`${path} has an invalid or duplicate release package name: ${name}`);
    }
    workspaceNames.add(name);
    if (optionalBooleanField(manifest, 'private', `${path}.private`) === true) {
      privateNames.add(name);
      continue;
    }
    publicManifests.push({ path, manifest });
    const { runtime, optional } = effectiveRuntimeDependencies(manifest, path);
    const peers = readDependencies(manifest, path, PEER_DEPENDENCIES);
    packages.set(name, [...runtime, ...optional, ...peers].map(({ packageName }) => packageName));
  }
  for (const { path, manifest } of publicManifests) {
    checkRequiredWorkspaceDependencies(manifest, path, privateNames);
  }
  return inDependencyOrder(packages);
}

function workspaceManifestPaths(root: string): readonly string[] {
  const source = loadReleaseProfile(root).version_sources.find((entry) => entry.path === WORKSPACE_MANIFESTS);
  if (source === undefined) {
    throw new Error(`release profile must lock versions for ${WORKSPACE_MANIFESTS}`);
  }
  return expandVersionSourcePaths(root, source);
}

function readDependencies(manifest: YAMLMap, path: string, field: string) {
  const dependencies = manifest.get(field, true);
  if (dependencies === undefined) {
    return [];
  }
  if (!isMap(dependencies)) {
    throw new Error(`${path}.${field} must be a package-name map`);
  }
  return dependencies.items.map(({ key, value }) => {
    if (!isScalar(key) || typeof key.value !== 'string') {
      throw new Error(`${path}.${field} must have package-name keys`);
    }
    const spec = isScalar(value) && typeof value.value === 'string' ? value.value : '';
    return { declaredName: key.value, packageName: npmAliasTarget(spec) ?? key.value, spec };
  });
}

function npmAliasTarget(spec: string): string | undefined {
  if (!spec.startsWith('npm:')) {
    return undefined;
  }
  const target = spec.slice('npm:'.length);
  const versionSeparator = target.indexOf('@', 1);
  return versionSeparator < 0 ? target : target.slice(0, versionSeparator);
}

function effectiveRuntimeDependencies(manifest: YAMLMap, path: string) {
  const optional = readDependencies(manifest, path, OPTIONAL_DEPENDENCIES);
  const optionalNames = new Set(optional.map(({ declaredName }) => declaredName));
  const runtime = readDependencies(manifest, path, REQUIRED_DEPENDENCIES)
    .filter(({ declaredName }) => !optionalNames.has(declaredName));
  return { runtime, optional };
}

export function requiredDependencies(manifest: YAMLMap, path: string) {
  const { runtime } = effectiveRuntimeDependencies(manifest, path);
  const peerMetadata = manifest.get('peerDependenciesMeta', true);
  const peers = readDependencies(manifest, path, PEER_DEPENDENCIES).filter(({ declaredName }) => {
    const metadata = isMap(peerMetadata) ? peerMetadata.get(declaredName, true) : undefined;
    const optional = isMap(metadata) ? metadata.get('optional', true) : undefined;
    return !(isScalar(optional) && optional.value === true);
  });
  return { runtime, peers };
}

function checkRequiredWorkspaceDependencies(manifest: YAMLMap, path: string, privateNames: ReadonlySet<string>): void {
  const { runtime, peers } = requiredDependencies(manifest, path);
  for (const { packageName } of runtime) {
    if (privateNames.has(packageName)) {
      throw new Error(`${path} requires private workspace ${packageName}`);
    }
  }
  for (const { packageName } of peers) {
    if (privateNames.has(packageName)) {
      throw new Error(`${path} requires private workspace ${packageName} as a peer`);
    }
  }
}

export function packedConsumerWorkspacePlan(root: string) {
  const rootPath = 'package.json';
  const manifest = readMapDocument(join(root, rootPath), rootPath);
  const rootName = requireStringField(manifest, 'name', 'package.json.name');
  const version = requireStringField(manifest, 'version', 'package.json.version');
  const workspaces = new Map(workspaceManifestPaths(root).map((path) => {
    const workspace = readMapDocument(join(root, path), path);
    return [requireStringField(workspace, 'name', `${path}.name`), { path, workspace }];
  }));
  const seen = new Set<string>();
  const names: string[] = [];
  const edges: { owner: string; declaredName: string; packageName: string; spec: string }[] = [];

  function addRequiredWorkspaces(owner: string, source: YAMLMap, ownerPath: string): void {
    const { runtime, peers } = requiredDependencies(source, ownerPath);
    for (const { declaredName, packageName, spec } of [...runtime, ...peers]) {
      const found = workspaces.get(packageName);
      if (!found) {
        continue;
      }
      const { path, workspace } = found;
      if (optionalBooleanField(workspace, 'private', `${path}.private`) === true) {
        throw new Error(`${ownerPath} requires private workspace ${packageName}`);
      }
      if (requireStringField(workspace, 'version', `${path}.version`) !== version
        || (spec !== version && spec !== `npm:${packageName}@${version}`)) {
        throw new Error(`${ownerPath} must require workspace ${packageName} at the exact release version ${version}`);
      }
      if (!NPM_NAME.test(declaredName)) {
        throw new Error(`${ownerPath} declares an invalid workspace install name: ${declaredName}`);
      }
      edges.push({ owner, declaredName, packageName, spec });
      if (!seen.has(packageName)) {
        seen.add(packageName);
        addRequiredWorkspaces(packageName, workspace, path);
        names.push(packageName);
      }
    }
  }
  addRequiredWorkspaces(rootName, manifest, rootPath);
  return { rootName, version, names, edges, workspaceNames: new Set(workspaces.keys()) };
}

function inDependencyOrder(packages: Map<string, readonly string[]>): readonly string[] {
  const remaining = new Set([...PREFERRED_PACKAGE_ORDER, ...[...packages.keys()].sort()].filter((name) => packages.has(name)));
  const ordered: string[] = [];
  while (remaining.size > 0) {
    const next = [...remaining].find((name) => packages.get(name)?.every((dependency) => !remaining.has(dependency)));
    if (next === undefined) {
      throw new Error(`workspace dependency cycle: ${[...remaining].join(', ')}`);
    }
    ordered.push(next);
    remaining.delete(next);
  }
  return ordered;
}

function requireSuccess(message: string, result: CommandResult): string {
  if (result.status !== 0) {
    throw new Error(`${message}: ${result.stderr.trim() || result.stdout.trim() || result.status}`);
  }
  return result.stdout.trim();
}

export function preflightWorkspacePackages(root: string, version: string, run: ReleaseCommand): void {
  for (const name of publicWorkspaces(root, version)) {
    const result = run('node', ['scripts/package-payload/CheckPackagePayload.ts', '--workspace', name], root);
    const report = requireSuccess(`${name} package payload check failed`, result);
    console.log(`${name}: ${report}`);
  }
}

function registryHasVersion(root: string, spec: string, version: string, run: ReleaseCommand): boolean {
  const result = run('npm', ['view', spec, 'version', '--json', '--prefer-online', NPM_REGISTRY], root);
  const decoder = new NpmRegistryProbeDecoder();
  if (result.status !== 0 && decoder.isMissingPackage(result.stdout)) {
    return false;
  }
  const output = requireSuccess(`${spec} registry lookup failed`, result);
  if (decoder.version(output) !== version) {
    throw new Error(`${spec} registry lookup returned an unexpected version`);
  }
  return true;
}

export function publishWorkspacePackages(root: string, version: string, run: ReleaseCommand): void {
  for (const name of publicWorkspaces(root, version)) {
    const spec = `${name}@${version}`;
    if (registryHasVersion(root, spec, version, run)) {
      console.log(`${spec} already exists on npm`);
      continue;
    }
    const distTag = requireSuccess(
      `${spec} dist-tag lookup failed`,
      run('bash', ['scripts/compute-npm-dist-tag.sh', version, name], root)
    );
    if (!/^(?:latest|next|beta|alpha|maintenance-v[0-9]+)$/u.test(distTag)) {
      throw new Error(`${spec} dist-tag lookup returned an unexpected tag`);
    }
    const result = run('npm', [
      'publish', '--workspace', name, '--access', 'public', '--tag', distTag, '--provenance', NPM_REGISTRY,
    ], root);
    requireSuccess(`${spec} npm publish failed`, result);
    if (!registryHasVersion(root, spec, version, run)) {
      throw new Error(`${spec} does not resolve on the npm registry after publishing`);
    }
    console.log(`${spec} resolves on npm`);
  }
}

const runCommand: ReleaseCommand = (program, args, cwd) => {
  const result = spawnSync(program, [...args], {
    cwd,
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.error !== undefined || result.status === null) {
    throw new Error(`${program} could not complete: ${result.error?.message ?? result.signal}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

function main(): void {
  const [command, version] = process.argv.slice(2);
  if ((command !== 'preflight' && command !== 'publish') || !version || process.argv.length !== 4) {
    throw new Error('usage: node scripts/workspace-release.ts <preflight|publish> VERSION');
  }
  if (command === 'preflight') {
    preflightWorkspacePackages(process.cwd(), version, runCommand);
  } else {
    publishWorkspacePackages(process.cwd(), version, runCommand);
  }
}

const invoked = process.argv[1];
if (invoked !== undefined && import.meta.url === pathToFileURL(invoked).href) {
  try {
    main();
  } catch (error) {
    console.error(`workspace-release: ${formatFailure(error)}`);
    process.exitCode = 1;
  }
}
