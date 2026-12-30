import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runPolicyCli } from '../../../scripts/ts-policy-check.ts';

const NESTED = 'nested';

/** After it lists a directory, this file system no longer has the directory's `nested` child. */
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    readdir: async (dir: string, options: { readonly withFileTypes: true }) => {
      const entries = await real.readdir(dir, options);
      await real.rm(join(dir, NESTED), { recursive: true, force: true });
      return entries;
    },
  };
});

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'git-warp-ts-policy-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('refuses a listed directory that is absent, although an absent scan root is skipped (#1407)', async () => {
  const io = { log: vi.fn(), error: vi.fn() };
  expect(await runPolicyCli(root, io)).toBe(0);
  mkdirSync(join(root, 'src', NESTED), { recursive: true });

  const code = await runPolicyCli(root, io);

  expect(code).toBe(1);
  expect(io.error.mock.calls).toEqual([[expect.stringContaining(`cannot run the gate: Failed to load ${join(root, 'src', NESTED)}: ENOENT`)]]);
});
