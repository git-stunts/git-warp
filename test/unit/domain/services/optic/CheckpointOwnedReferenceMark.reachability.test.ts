/**
 * #1310 maintainer ruling (issuecomment-7420032234): the checkpoint
 * owned-references mark check stays on the legacy checkpoint-tail basis
 * loader, which #814 deletes with the mark. No cone read path and no
 * cone-backed Optic read path may reach that loader, and no other domain
 * module reads the checkpoint mark.
 *
 * The walk follows every relative static, type and literal dynamic import,
 * so it over-approximates what can run: a module that it does not reach
 * cannot call the check.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const LEGACY_LOADER = 'src/domain/services/optic/CheckpointTailBasisLoader.ts';
/** The held value of `CheckpointBasis.ownedReferences`, as domain code compares it. */
const HELD_MARK = /'held'/u;

/** Entry modules of the cone read, cone write and cone-backed Optic read paths. */
const BOUNDED_ENTRIES: readonly string[] = Object.freeze([
  'src/domain/services/cone/ConeIngest.ts',
  'src/domain/services/cone/ConeLaneBasis.ts',
  'src/domain/services/read/ConeReadExecutor.ts',
  'src/application/Optic.ts',
  'src/application/ObservedWarpRuntime.ts',
]);

function repoPath(path: string): string {
  return relative(REPO_ROOT, path).split(sep).join('/');
}

function importsOf(path: string): string[] {
  const info = ts.preProcessFile(readFileSync(path, 'utf8'), true, true);
  return [...info.importedFiles, ...info.referencedFiles].flatMap(({ fileName }) => {
    if (!fileName.startsWith('.')) {
      return [];
    }
    const target = resolve(dirname(path), fileName);
    const found = [target, target.replace(/\.js$/u, '.ts'), `${target}.ts`, join(target, 'index.ts')]
      .find((candidate) => candidate.endsWith('.ts') && existsSync(candidate));
    return found === undefined ? [] : [found];
  });
}

/** Every module that `entry` reaches through relative imports, as repository paths. */
function reachedFrom(entry: string): ReadonlySet<string> {
  const pending = [join(REPO_ROOT, entry)];
  const seen = new Set<string>();
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (!seen.has(path)) {
      seen.add(path);
      pending.push(...importsOf(path));
    }
  }
  return new Set([...seen].map(repoPath));
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('checkpoint owned-references mark check reachability (#1310 ruling)', () => {
  it.each(BOUNDED_ENTRIES)('the legacy loader is not reachable from %s', (entry) => {
    const reached = reachedFrom(entry);
    expect(reached.has(entry)).toBe(true);
    expect(reached.has(LEGACY_LOADER)).toBe(false);
  });

  it('only the legacy checkpoint-tail basis loader reads the checkpoint mark in domain code', () => {
    const readers = sources(join(REPO_ROOT, 'src/domain'))
      .filter((path) => HELD_MARK.test(readFileSync(path, 'utf8')))
      .map(repoPath);
    expect(readers).toEqual([LEGACY_LOADER]);
  });
});
