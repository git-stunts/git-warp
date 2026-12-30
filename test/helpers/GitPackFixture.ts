import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Git's own list of the variables, such as `GIT_DIR`, that tie a process to one repository. */
const REPOSITORY_VARIABLES: ReadonlySet<string> = new Set(
  execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split('\n'),
);

/** The process environment without those variables, which Git honors over the working directory. */
function repositoryNeutralEnvironment(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_VARIABLES.has(name)));
}

function git(cwd: string, args: readonly string[], input?: string): string {
  return execFileSync('git', args, { cwd, env: repositoryNeutralEnvironment(), input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** Makes every later fast-import in this repository keep its pack, as a bulk load does. */
export function keepImportPacks(cwd: string): void {
  git(cwd, ['config', 'fastimport.unpackLimit', '1']);
}

/** One bulk import for each pack; a distinct branch names the objects of each. */
export function writePacks(cwd: string, count: number, label = 'fixture'): void {
  keepImportPacks(cwd);
  for (let number = 0; number < count; number += 1) {
    const name = `${label}-${String(number)}`;
    git(cwd, ['fast-import', '--quiet', '--done'], [
      `commit refs/heads/${name}`,
      'committer Fixture <fixture@example.invalid> 0 +0000',
      `data ${name.length}`, name,
      'M 100644 inline fixture.txt',
      `data ${name.length}`, name,
      '', 'done', '',
    ].join('\n'));
  }
}

/** The pack files of a repository, by name. */
export function packFiles(cwd: string): string[] {
  return readdirSync(join(cwd, '.git', 'objects', 'pack')).filter((file) => file.endsWith('.pack')).sort();
}

/** Every object the repository holds, by id. */
export function objectIds(cwd: string): string[] {
  return git(cwd, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']).trim().split('\n').sort();
}

/** The full content of each named object. `git cat-file` reports an absent object as `<id> missing`. */
export function objectContents(cwd: string, ids: readonly string[]): string {
  return git(cwd, ['cat-file', '--batch'], `${ids.join('\n')}\n`);
}
