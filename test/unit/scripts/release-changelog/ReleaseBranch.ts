import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { vi } from 'vitest';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- An older fix.\n\n## [20.0.0] - 2026-10-03\n\n- Released.\n';

type Outcome = Readonly<{ status: number; stdout: string; stderr: string }>;
type Listed = Readonly<{ number: number; body: string; mergeCommit: Readonly<{ oid: string }> }>;

/**
 * A repository after the release v20.0.0, with `origin/main` at `main` and the release branch
 * `release/v21.0.0` checked out. A stub `gh` lists the pull requests that `merge` records.
 */
export default class ReleaseBranch {
  readonly directory = mkdtempSync(join(tmpdir(), 'git-warp-release-branch-'));
  readonly bin = mkdtempSync(join(tmpdir(), 'git-warp-release-bin-'));
  readonly #merged: Listed[] = [];

  constructor() {
    this.write('CHANGELOG.md', CHANGELOG);
    this.write('package.json', '{ "version": "21.0.0" }\n');
    this.write('jsr.json', '{ "version": "21.0.0" }\n');
    mkdirSync(join(this.directory, 'scripts'));
    for (const script of ['release-preflight.sh', 'release-guard.sh']) {
      copyFileSync(join(ROOT, 'scripts', script), join(this.directory, 'scripts', script));
    }
    for (const module of ['release-changelog', 'release-pr', 'coverage-evidence', 'formatFailure.ts']) {
      symlinkSync(join(ROOT, 'scripts', module), join(this.directory, 'scripts', module));
    }
    this.git('init', '--quiet', '--initial-branch=main');
    this.commit('release v20.0.0');
    this.git('tag', 'v20.0.0');
    this.#stub('npm', 'exit 1');
    this.#stub('gh', `[ "$1 $2" = "pr list" ] || exit 9\ncat "${join(this.bin, 'pull-requests.json')}"`);
    this.merge(41, '## Changelog\n\nAdded: A new page.\n');
    this.git('checkout', '--quiet', '-b', 'release/v21.0.0');
  }

  /** Merges a pull request into `main` and `origin/main`, and returns to the branch that was checked out. */
  merge(number: number, body: string): void {
    const branch = this.git('branch', '--show-current').trim();
    this.git('checkout', '--quiet', 'main');
    this.write(`source-${String(number)}.txt`, 'a change\n');
    this.commit(`Merge pull request #${String(number)}`);
    this.record(number, body);
    this.git('checkout', '--quiet', branch);
  }

  /** Merges the release branch into `main` as pull request `number`, and stays on `main`. */
  mergeRelease(number: number): void {
    this.git('checkout', '--quiet', 'main');
    this.git('merge', '--quiet', '--no-ff', '-m', `Merge pull request #${String(number)}`, 'release/v21.0.0');
    this.record(number, '## Changelog\n\nnone\n');
  }

  /** Lists `number` as merged by HEAD, and moves `origin/main` there. A second call replaces the body only. */
  record(number: number, body: string): void {
    const earlier = this.#merged.findIndex((listed) => listed.number === number);
    if (earlier >= 0) {
      this.#merged.splice(earlier, 1, { ...this.#merged[earlier]!, body });
    } else {
      this.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      this.#merged.push({ number, body, mergeCommit: { oid: this.head() } });
    }
    writeFileSync(join(this.bin, 'pull-requests.json'), JSON.stringify(this.#merged));
  }

  head(): string {
    return this.git('rev-parse', 'HEAD').trim();
  }

  changelog(): string {
    return readFileSync(join(this.directory, 'CHANGELOG.md'), 'utf8');
  }

  write(path: string, text: string): void {
    writeFileSync(join(this.directory, path), text);
  }

  commit(message: string): void {
    this.git('add', '.');
    this.git('commit', '--quiet', '-m', message);
  }

  git(...args: readonly string[]): string {
    const result = this.run('git', args);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout;
  }

  /** Runs a command as a child process in the repository. */
  run(command: string, args: readonly string[]) {
    return spawnSync(command, args, { cwd: this.directory, encoding: 'utf8', env: this.#environment() });
  }

  /** Runs the entry script in this process, so that a coverage report sees its lines. */
  async command(script: string, ...args: readonly string[]): Promise<Outcome> {
    const before = { argv: process.argv, cwd: process.cwd(), exitCode: process.exitCode };
    const written = { stdout: '', stderr: '' };
    const spies = (['stdout', 'stderr'] as const).map((name) => vi.spyOn(process[name], 'write').mockImplementation((text) => {
      written[name] += String(text);
      return true;
    }));
    for (const [name, value] of Object.entries(this.#environment())) vi.stubEnv(name, value);
    try {
      process.argv = ['node', script, ...args];
      process.exitCode = 0;
      process.chdir(this.directory);
      vi.resetModules();
      await import(join(ROOT, script));
      return { status: Number(process.exitCode), ...written };
    } finally {
      process.chdir(before.cwd);
      process.argv = before.argv;
      process.exitCode = before.exitCode;
      vi.unstubAllEnvs();
      for (const spy of spies) spy.mockRestore();
    }
  }

  remove(): void {
    rmSync(this.directory, { force: true, recursive: true });
    rmSync(this.bin, { force: true, recursive: true });
  }

  #environment(): Readonly<Record<string, string>> {
    return {
      PATH: `${this.bin}:${process.env['PATH'] ?? ''}`,
      HOME: this.bin,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    };
  }

  #stub(name: string, script: string): void {
    writeFileSync(join(this.bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(this.bin, name), 0o755);
  }
}
