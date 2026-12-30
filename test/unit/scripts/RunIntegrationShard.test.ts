import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Oracle: git-stunts/git-warp#1327. The integration shards of test-node (22) together run
// every file of the lane exactly once, and never the file that has its own lane.

const directories: string[] = [];
const runner = resolve('scripts/RunIntegrationShard.ts');
const CASE_TIMEOUT = 200000;
const LANE = ['a', 'b', 'c', 'd', 'nested/e'].map((name) => `test/integration/${name}.test.ts`);
const OWN_LANES = ['test/integration/api/content-attachment.test.ts'];

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'integration-shards-'));
  directories.push(root);
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(root, 'vitest.config.ts'), "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: {} });\n");
  const write = (path: string, body: string): void => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), `import { it, expect } from 'vitest';\nit('runs', () => ${body});\n`);
  };
  for (const path of LANE) write(path, 'expect(1).toBe(1)');
  for (const path of OWN_LANES) write(path, "expect('own lane').toBe('never run here')");
  return root;
}

function run(root: string, ...args: string[]) {
  // Plain reporter output, so that the file lines can be read; FORCE_COLOR would win over NO_COLOR.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'FORCE_COLOR')), NO_COLOR: '1' };
  const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8', timeout: 80000, env });
  const output = result.stdout + result.stderr;
  const files = [...output.matchAll(/✓ (test\/integration\/\S+)/gu)].map((match) => match[1] ?? '');
  return { status: result.status, output, files };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('integration shard runner', () => {
  it('runs every lane file in exactly one shard and skips the files with their own lanes', () => {
    const root = fixture();
    const first = run(root, '1/2');
    const second = run(root, '2/2');

    expect(first.status, first.output).toBe(0);
    expect(second.status, second.output).toBe(0);
    expect(first.output).toContain(`integration-shard: shard 1/2 runs ${String(first.files.length)} of 5 files`);
    expect(first.files.length).toBeGreaterThan(0);
    expect(second.files.length).toBeGreaterThan(0);
    expect([...first.files, ...second.files].sort()).toEqual(LANE);
    // `npm run test:weights` measures the files again from these reports (#1662).
    expect(readdirSync(join(root, 'integration-shards')).sort()).toEqual(['blob-1-2.json', 'blob-2-2.json']);
    expect(first.output).toMatch(/^test-memory: peak \d+\.\d\d GiB of /mu);
  }, CASE_TIMEOUT);

  it('refuses a missing or invalid shard argument', () => {
    const root = fixture();

    for (const args of [[], ['3/2'], ['all']]) {
      const result = run(root, ...args);
      expect(result.status).toBe(1);
      expect(result.output).toContain('shard-selection:');
    }
  }, CASE_TIMEOUT);
});
