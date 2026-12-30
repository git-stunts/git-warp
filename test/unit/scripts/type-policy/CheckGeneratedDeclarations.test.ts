import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../../../package.json' with { type: 'json' };

const originalArgv = process.argv;
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'generated-declarations-'));
  process.exitCode = 0;
});

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = 0;
  vi.restoreAllMocks();
  vi.resetModules();
  rmSync(directory, { recursive: true, force: true });
});

/** Runs the script in this process over `files`; returns what it printed. */
async function check(files: Readonly<Record<string, string>>): Promise<{ readonly out: string[]; readonly err: string[] }> {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  process.argv = [process.execPath, 'CheckGeneratedDeclarations.ts', directory];
  await import('../../../../scripts/type-policy/CheckGeneratedDeclarations.ts');
  return { out: log.mock.calls.map(([line]) => String(line)), err: error.mock.calls.map(([line]) => String(line)) };
}

describe('CheckGeneratedDeclarations', () => {
  it('runs after the build in the declaration surface gate', () => {
    const steps = packageJson.scripts['typecheck:surface'].split(' && ');

    expect(steps[0]).toBe('npm run build --silent');
    expect(steps.slice(1)).toContain('node scripts/type-policy/CheckGeneratedDeclarations.ts');
  });

  it('passes declarations that mention any only in comments, and counts them', async () => {
    const run = await check({
      'index.d.ts': '/** Never any. */\nexport declare const ok: boolean;\n',
      'src/Part.d.ts': "export type Mode = 'any';\n",
      'index.js': 'export const any = 1;\n',
    });

    expect(run).toEqual({ out: ['generated declarations: no explicit any in 2 file(s)'], err: [] });
    expect(process.exitCode).toBe(0);
  });

  it('names the file and line of an any in a nested declaration', async () => {
    const run = await check({
      'index.d.ts': 'export declare const ok: boolean;\n',
      'src/Part.d.ts': 'export declare const a: 1;\nexport declare const leaked: any;\n',
    });

    expect(run).toEqual({ out: [], err: [`${join(directory, 'src/Part.d.ts')}:2: 'any' in type declaration`] });
    expect(process.exitCode).toBe(1);
  });

  it('refuses a directory without declarations instead of passing on nothing', async () => {
    const run = await check({ 'index.js': 'export const x = 1;\n' });

    expect(run.out).toEqual([]);
    expect(run.err).toEqual([`generated declarations: ${directory} holds no declaration file; build the package first`]);
    expect(process.exitCode).toBe(1);
  });

  it('reads the build output when it gets no argument', async () => {
    const listFiles = vi.fn((_directory: string, _suffix: string): string[] => []);
    vi.doMock('../../../../scripts/package-payload/PackedArtifactFiles.ts', () => ({ listFiles }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.argv = [process.execPath, 'CheckGeneratedDeclarations.ts'];

    await import('../../../../scripts/type-policy/CheckGeneratedDeclarations.ts');

    expect(listFiles).toHaveBeenCalledExactlyOnceWith('dist', '.d.ts');
    vi.doUnmock('../../../../scripts/package-payload/PackedArtifactFiles.ts');
  });
});
