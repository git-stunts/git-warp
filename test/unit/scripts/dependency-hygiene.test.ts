import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import PackedArtifactBoundaryAdapter from '../../../src/infrastructure/adapters/PackedArtifactBoundaryAdapter.ts';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const REPO_ROOT = new URL('../../../', import.meta.url);

const DECLARATION_FILES: readonly string[] = [
  'trailer-codec-index.d.ts.txt',
];

const DECLARATION_README_HEADINGS: readonly string[] = [
  '### `@git-stunts/trailer-codec@2.1.1`',
];

const PACKAGE_FILE_SCHEMA = z.object({
  dependencies: z.record(z.string(), z.string()),
});

const DENO_IMPORT_MAP_SCHEMA = z.object({
  imports: z.record(z.string(), z.string()),
});

const PACKAGE_LOCK_SCHEMA = z.object({
  packages: z.record(z.string(), z.object({ version: z.string().optional() })),
});

const PLUMBING_PACKAGE = '@git-stunts/plumbing';
const PLUMBING_INSTALL_PATH = /(?:^|\/)node_modules\/@git-stunts\/plumbing$/u;

const SHARED_RUNTIME_DEPENDENCIES: readonly string[] = [
  '@git-stunts/git-cas',
  '@git-stunts/plumbing',
  'zod',
];

function repoPath(relativePath: string): URL {
  return new URL(relativePath, REPO_ROOT);
}

function requireEntry(entries: Readonly<Record<string, string>>, name: string): string {
  const value = entries[name];
  if (value === undefined) {
    throw new Error(`Missing dependency entry: ${name}`);
  }
  return value;
}

describe('dependency hygiene', () => {
  it('allows only the reviewed developer-tool security overrides', async () => {
    const packageJson = await readFile(repoPath('package.json'), 'utf8');

    const manifest = new PackedArtifactBoundaryAdapter().read(
      fileURLToPath(repoPath('package.json')),
      z.object({ overrides: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])) })
    );
    // Exact allowlist: each out-of-range security fix needs caller evidence and review.
    expect(manifest.overrides).toEqual({
      eslint: { minimatch: '11.0.25' },
      '@eslint/config-array': { minimatch: '11.0.25' },
      '@typescript-eslint/typescript-estree': { minimatch: '11.0.25' },
      '@vercel/nft': { glob: '15.0.21' },
      '@mapbox/node-pre-gyp': { tar: '8.2.3' },
      'markdownlint-cli': { minimatch: '11.0.25', 'js-yaml': '5.4.2', 'smol-toml': '1.9.0' },
      katex: '0.18.2',
    });
    expect(packageJson).not.toContain('"tar": "7.5.16"');
    expect(packageJson).toContain('"zod": "^4.6.7"');
    expect(packageJson).not.toContain('"patch-package"');
    expect(packageJson).toContain('./scripts/TrailerCodecDeclarationInstaller.ts');
    expect(packageJson).toContain('&& node scripts/setup-hooks.ts');
  });

  it('documents the exact dependency-local declaration inventory', async () => {
    const patchFiles = (await readdir(repoPath('patches')))
      .filter((fileName) => fileName.endsWith('.d.ts.txt') || fileName.endsWith('.patch'))
      .sort();
    const readme = await readFile(repoPath('patches/README.md'), 'utf8');

    expect(patchFiles).toEqual(DECLARATION_FILES);

    for (const heading of DECLARATION_README_HEADINGS) {
      expect(readme).toContain(heading);
    }
  });

  it('locks exactly one @git-stunts/plumbing copy, shared by git-warp and git-cas', () => {
    // git-cas recognises plumbing errors with instanceof; a nested second copy breaks that.
    const reader = new PackedArtifactBoundaryAdapter();
    const packageFile = reader.read(fileURLToPath(repoPath('package.json')), PACKAGE_FILE_SCHEMA);
    const lock = reader.read(fileURLToPath(repoPath('package-lock.json')), PACKAGE_LOCK_SCHEMA);

    const plumbingCopies = Object.entries(lock.packages)
      .filter(([installPath]) => PLUMBING_INSTALL_PATH.test(installPath))
      .map(([installPath, entry]) => ({ installPath, version: entry.version }));

    expect(plumbingCopies).toEqual([
      {
        installPath: `node_modules/${PLUMBING_PACKAGE}`,
        version: requireEntry(packageFile.dependencies, PLUMBING_PACKAGE),
      },
    ]);
  });

  it('keeps Deno on the same schema and git storage ranges as the package manifest', async () => {
    const reader = new PackedArtifactBoundaryAdapter();
    const packageFile = reader.read(fileURLToPath(repoPath('package.json')), PACKAGE_FILE_SCHEMA);
    const denoImportMap = reader.read(
      fileURLToPath(repoPath('test/runtime/deno/deno.json')), DENO_IMPORT_MAP_SCHEMA
    );

    for (const dependency of SHARED_RUNTIME_DEPENDENCIES) {
      const range = requireEntry(packageFile.dependencies, dependency);
      expect(requireEntry(denoImportMap.imports, dependency)).toBe(`npm:${dependency}@${range}`);
    }
  });
});
