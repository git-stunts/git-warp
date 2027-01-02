import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Oracle: git-stunts/git-warp#1662 and #1009. The build emits JavaScript without comments and
// declarations with them, in two passes at the same time. Only the declaration pass checks the
// types, so a type error must still fail the build.

const directories: string[] = [];
const TIMEOUT = 60000;

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function emit(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'emit-distribution-'));
  directories.push(root);
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/value.ts'), source);
  writeFileSync(join(root, 'tsconfig.publish.json'), JSON.stringify({
    compilerOptions: { target: 'ESNext', module: 'NodeNext', strict: true, declaration: true, types: [], outDir: 'dist', rootDir: '.' }, include: ['src'],
  }));
  const result = spawnSync(process.execPath, [resolve('scripts/package-payload/EmitDistribution.ts')], { cwd: root, encoding: 'utf8', timeout: TIMEOUT });
  return { root, status: result.status, output: result.stdout + result.stderr };
}

describe('EmitDistribution', () => {
  it('emits JavaScript without comments and declarations with them', () => {
    const { root, status, output } = emit('/** The answer. */\nexport const value: number = 42;\n');

    expect(status, output).toBe(0);
    expect(readFileSync(join(root, 'dist/src/value.js'), 'utf8')).not.toContain('The answer.');
    expect(readFileSync(join(root, 'dist/src/value.d.ts'), 'utf8')).toContain('/** The answer. */');
  }, TIMEOUT);

  it('fails for a type error, and reports it once', () => {
    const { status, output } = emit("export const value: number = 'text';\n");

    expect(status).not.toBe(0);
    expect(output.match(/error TS2322/gu)).toHaveLength(1);
  }, TIMEOUT);
});
