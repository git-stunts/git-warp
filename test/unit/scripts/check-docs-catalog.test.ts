import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const command = join(repository, 'scripts/check-docs-catalog.ts');
const catalog = 'docs/topics/catalog.yaml';
const livePages = [
  'README.md',
  'ARCHITECTURE.md',
  'CHANGELOG.md',
  'docs/topics/README.md',
  'docs/topics/api/README.md',
  'docs/operations/README.md',
  'docs/migrations/v21/README.md',
];

function entry(path: string) {
  return {
    path,
    title: 'Test page',
    type: 'reference',
    audience: 'contributors',
    source: 'README.md',
    freshness: 'human-reviewed',
  };
}

function run(root: string) {
  return spawnSync(process.execPath, [command], { cwd: root, encoding: 'utf8' });
}

function runFixture({
  pages = livePages,
  source = stringify({ pages: livePages.map(entry) }),
}: { pages?: string[]; source?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'git-warp-docs-catalog-'));
  try {
    for (const path of [...pages, catalog]) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, path === catalog ? source : '# Test page\n');
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

describe('docs catalog check', () => {
  it('accepts the live catalog', () => {
    const result = run(repository);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('reports a catalog entry whose page has moved', () => {
    const pages = livePages.map((path) =>
      path === 'docs/topics/api/README.md' ? 'docs/topics/api/renamed.md' : path);
    const result = runFixture({ pages });
    expect(result.stderr).toContain('missing catalog page docs/topics/api/README.md');
    expect(result.status).toBe(1);
  });

  it('requires a root public page even when it is missing from both the tree and catalog', () => {
    const path = 'ARCHITECTURE.md';
    const pages = livePages.filter((page) => page !== path);
    const result = runFixture({ pages, source: stringify({ pages: pages.map(entry) }) });
    expect(result.stderr).toContain(`missing catalog entry for ${path}`);
    expect(result.status).toBe(1);
  });

  it('reports an uncataloged page in a nested topic directory', () => {
    const path = 'docs/topics/api/new.md';
    const result = runFixture({ pages: [...livePages, path] });
    expect(result.stderr).toContain(`missing catalog entry for ${path}`);
    expect(result.status).toBe(1);
  });

  it.each([
    ['page type', { type: 'manual' }, 'type'],
    ['freshness policy', { freshness: 'later' }, 'freshness'],
    ['missing audience', { audience: undefined }, 'audience'],
  ])('rejects invalid metadata (%s)', (_name, overrides, field) => {
    const pages = livePages.map((path) =>
      path === 'README.md' ? { ...entry(path), ...overrides } : entry(path));
    const result = runFixture({ source: stringify({ pages }) });
    expect(result.stderr).toContain(`README.md: invalid ${field}`);
    expect(result.status).toBe(1);
  });

  it.each([
    ['empty', 'pages: []', 'pages must be a non-empty sequence'],
    ['malformed', 'pages: [', 'could not parse catalog'],
  ])('rejects %s catalog content', (_name, source, message) => {
    const result = runFixture({ source });
    expect(result.stderr).toContain(message);
    expect(result.status).toBe(1);
  });
});
