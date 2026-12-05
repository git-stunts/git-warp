import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDefaultGitPlumbing } from '../../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import { createGitRepo } from '../../../helpers/WarpGraphTestRepositories.ts';

const REPACK = ['repack', '--geometric=2', '-d'];
const REFUSED = [
  ['repack', '-a', '-d'],
  ['repack', '--geometric=3', '-d'],
  ['repack', '--geometric=2'],
  ['repack', '--geometric=2', '-d', 'fixture.txt'],
];

function git(cwd: string, args: readonly string[], input?: string): Buffer {
  return execFileSync('git', args, { cwd, input, timeout: 20_000 });
}

async function packs(cwd: string): Promise<string[]> {
  const files = await readdir(join(cwd, '.git', 'objects', 'pack'));
  return files.filter((file) => file.endsWith('.pack')).sort();
}

/** Each fast-import writes one equally sized pack, referenced by a distinct branch. */
function writePacks(cwd: string, count: number): void {
  git(cwd, ['config', 'fastimport.unpackLimit', '1']);
  for (let number = 0; number < count; number += 1) {
    const id = String(number);
    const commands = [
      `commit refs/heads/fixture-${id}`,
      'committer Fixture <fixture@example.invalid> 0 +0000',
      'data <<END',
      `fixture commit ${id}`,
      'END',
      'M 100644 inline fixture.txt',
      'data <<END',
      `fixture contents ${id}`,
      'END',
      '',
      'done',
      '',
    ];
    git(cwd, ['fast-import', '--quiet', '--done'], commands.join('\n'));
  }
}

function objects(cwd: string): string {
  const output = git(cwd, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']);
  return output.toString('utf8').trim().split('\n').sort().join('\n') + '\n';
}

/** Git writes Trace2 events from inside a started process. Calibrate with the allowed call. */
async function checkAdmission(cwd: string): Promise<void> {
  const config = join(cwd, '.git', 'fixture.gitconfig');
  const trace = join(cwd, '.git', 'fixture-trace.jsonl');
  git(cwd, ['config', '--file', config, 'trace2.eventTarget', trace]);
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  try {
    const plumbing = await openDefaultGitPlumbing(cwd);
    await plumbing.execute({ args: [...REPACK] });
    const afterRepack = await readFile(trace, 'utf8');
    expect(afterRepack.split('\n').some((line) => line.includes('"event":"start"') && line.includes('"repack"'))).toBe(true);

    for (const args of REFUSED) {
      await expect(plumbing.execute({ args }), args.join(' ')).rejects.toMatchObject({
        name: 'ProhibitedFlagError',
        operation: 'CommandSanitizer.sanitize',
        details: { flag: 'repack' },
      });
      expect(await readFile(trace, 'utf8'), args.join(' ')).toBe(afterRepack);
    }
  } finally {
    vi.unstubAllEnvs();
  }
}

describe('geometric repack through the default Git plumbing adapter (#1100)', () => {
  it('reduces several packs, preserves every object, and rejects the unsupported forms before Git starts', async () => {
    const repo = await createGitRepo('geometric-repack');
    try {
      const cwd = repo.tempDir;
      writePacks(cwd, 4);
      const before = await packs(cwd);
      expect(before).toHaveLength(4);
      const ids = objects(cwd);
      expect(ids.trim().split('\n')).toHaveLength(12);
      const original = git(cwd, ['cat-file', '--batch'], ids);

      await checkAdmission(cwd);

      const after = await packs(cwd);
      expect(after.length).toBeGreaterThan(0);
      expect(after.length).toBeLessThan(before.length);
      expect(objects(cwd)).toBe(ids);
      expect(git(cwd, ['cat-file', '--batch'], ids)).toEqual(original);
    } finally {
      await repo.cleanup();
    }
  });

  it('leaves a single pack and its objects readable', async () => {
    const repo = await createGitRepo('single-pack-repack');
    try {
      const cwd = repo.tempDir;
      writePacks(cwd, 1);
      expect(await packs(cwd)).toHaveLength(1);
      const ids = objects(cwd);
      const original = git(cwd, ['cat-file', '--batch'], ids);
      const plumbing = await openDefaultGitPlumbing(cwd);

      await plumbing.execute({ args: ['repack', '-d', '--geometric=2'] });

      expect(await packs(cwd)).toHaveLength(1);
      expect(objects(cwd)).toBe(ids);
      expect(git(cwd, ['cat-file', '--batch'], ids)).toEqual(original);
    } finally {
      await repo.cleanup();
    }
  });
});
