import { readFileSync, readdirSync, statSync } from 'node:fs';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { YAMLMap } from 'yaml';

const CATALOG = 'docs/topics/catalog.yaml';
const ROOT_PAGES = ['README.md', 'ARCHITECTURE.md', 'CHANGELOG.md', 'docs/topics/README.md'];
const PUBLIC_DIRECTORIES = ['docs/topics', 'docs/operations', 'docs/migrations'];
const PAGE_TYPES = new Set([
  'tutorial', 'how-to', 'reference', 'explanation', 'operator-guide', 'architecture', 'release-history',
]);
const FRESHNESS_POLICIES = new Set([
  'human-reviewed', 'generated', 'link-checked', 'source-cited', 'release-gated',
]);

class CatalogError extends Error {}

function requireText(entry: YAMLMap, field: string, label: string): string {
  const node = entry.get(field, true);
  if (!isScalar(node) || typeof node.value !== 'string' || node.value.trim() === '') {
    throw new CatalogError(`${label}: invalid ${field}, expected a non-empty string`);
  }
  return node.value;
}

function isRepositoryPath(path: string): boolean {
  return !path.includes('\\') && !path.includes(':')
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function listMarkdown(directory: string): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      paths.push(...listMarkdown(path));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      paths.push(path);
    }
  }
  return paths;
}

function validateEntry(entry: YAMLMap, label: string): string {
  const path = requireText(entry, 'path', label);
  if (!isRepositoryPath(path) || !path.endsWith('.md')) {
    throw new CatalogError(`${label}: invalid path, expected a repository-relative Markdown file`);
  }
  requireText(entry, 'title', path);
  requireText(entry, 'audience', path);
  const type = requireText(entry, 'type', path);
  if (!PAGE_TYPES.has(type)) {
    throw new CatalogError(`${path}: invalid type ${type}`);
  }
  const freshness = requireText(entry, 'freshness', path);
  if (!FRESHNESS_POLICIES.has(freshness)) {
    throw new CatalogError(`${path}: invalid freshness ${freshness}`);
  }
  const source = requireText(entry, 'source', path);
  if (!isRepositoryPath(source) || !statSync(source, { throwIfNoEntry: false })?.isFile()) {
    throw new CatalogError(`${path}: invalid source file ${source}`);
  }
  if (entry.has('notes')) {
    requireText(entry, 'notes', path);
  }
  return path;
}

function checkCatalog(): void {
  const document = parseDocument(readFileSync(CATALOG, 'utf8'));
  const parseProblem = document.errors[0] ?? document.warnings[0];
  if (parseProblem) {
    throw new CatalogError(`could not parse catalog: ${parseProblem.message}`);
  }
  const pages = isMap(document.contents) ? document.contents.get('pages', true) : undefined;
  if (!isSeq(pages) || pages.items.length === 0) {
    throw new CatalogError('pages must be a non-empty sequence');
  }

  const listed = new Set<string>();
  for (const [index, entry] of pages.items.entries()) {
    const label = `pages[${index}]`;
    if (!isMap(entry)) {
      throw new CatalogError(`${label}: expected a mapping`);
    }
    const path = validateEntry(entry, label);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new CatalogError(`missing catalog page ${path}`);
    }
    if (listed.has(path)) {
      throw new CatalogError(`duplicate catalog entry for ${path}`);
    }
    listed.add(path);
  }

  const requiredPaths = new Set([...ROOT_PAGES, ...PUBLIC_DIRECTORIES.flatMap(listMarkdown)]);
  const missing = [...requiredPaths].filter((path) => !listed.has(path)).sort();
  if (missing.length > 0) {
    throw new CatalogError(missing.map((path) => `missing catalog entry for ${path}`).join('\n'));
  }
  console.log(`docs-catalog: validated ${listed.size} documentation pages`);
}

try {
  checkCatalog();
} catch (error) {
  console.error(`docs-catalog: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
