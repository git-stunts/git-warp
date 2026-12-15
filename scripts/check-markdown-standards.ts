#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isScalar, parseDocument } from 'yaml';
import type { YAMLMap } from 'yaml';

export type StandardIssue = Readonly<{ readonly filePath: string; readonly line: number; readonly rule: string; readonly message: string }>;
export type ChangedDocs = Readonly<{ readonly added: readonly string[]; readonly modified: readonly string[] }>;
export type CheckOptions = Readonly<{ readonly root: string; readonly changedBase?: string; readonly changedDocs?: ChangedDocs; readonly runWideMd?: boolean }>;
type FenceState = Readonly<{ readonly ch: string; readonly len: number; readonly lang: string }>;

const SELF_PATH = fileURLToPath(import.meta.url);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'coverage', 'dist']);
const FRONTMATTER_ROOTS = new Set(['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'SECURITY.md']);
const EXEMPT_FILES = new Set(['AGENTS.md', 'CHANGELOG.md', 'ROADMAP.md', '.github/pull_request_template.md', 'docs/topics/vocabulary.generated.md']);
const EXEMPT_PREFIXES: readonly string[] = ['.github/ISSUE_TEMPLATE/'];
const ALLOWED_KEYS = new Set([
  'title', 'subtitle', 'summary', 'type', 'audience', 'visibility',
  'status', 'version', 'authors', 'created', 'updated', 'related', 'generated_by',
]);
const ALLOWED_TYPES = new Set(['tutorial', 'how-to', 'reference', 'explanation', 'troubleshooting', 'decision']);
const ALLOWED_VISIBILITIES = new Set(['public', 'internal', 'private']);
const ALLOWED_STATUSES = new Set(['draft', 'accepted', 'superseded']);
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`~]*)/;
const TABLE_SEP_RE = /^\s*\|[\s:|-]+\|\s*$/;
const NON_PROSE_RE = /^(?: {0,3}#{1,6}(?:\s|$)| {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|={2,}|-{2,})\s*$| {0,3}>|\s*\||\s*(?:[-*+]|\d+[.)])\s+| {2,}|\t| {0,3}\[[^\]]+\]:|\s*<)/;

function issue(filePath: string, line: number, rule: string, message: string): StandardIssue {
  return Object.freeze({ filePath, line, rule, message });
}

export function isExemptPath(relPath: string): boolean {
  return EXEMPT_FILES.has(relPath) || EXEMPT_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

export function requiresFrontmatter(relPath: string): boolean {
  return relPath.endsWith('.md') && !isExemptPath(relPath) && (relPath.startsWith('docs/') || FRONTMATTER_ROOTS.has(relPath));
}

export function isMaintainedDoc(relPath: string): boolean {
  return relPath.endsWith('.md') && relPath.startsWith('docs/') && !isExemptPath(relPath);
}

function frontmatterEndLine(lines: readonly string[]): number {
  if (lines[0] !== '---') { return -1; }
  for (let i = 1; i < lines.length; i += 1) { if (lines[i] === '---') { return i; } }
  return -1;
}

function openFence(line: string): FenceState | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (match === null) { return null; }
  const marker = match[1] ?? '```';
  return { ch: marker[0] ?? '`', len: marker.length, lang: (match[2] ?? '').toLowerCase() };
}

function isClosingFence(line: string, fence: FenceState): boolean {
  const trimmed = line.replace(/^ {0,3}/, '');
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fence.ch) { count += 1; }
  return count >= fence.len && trimmed.slice(count).trim() === '';
}

function scalarText(map: YAMLMap, key: string): string | null {
  const node = map.get(key, true);
  return isScalar(node) && typeof node.value === 'string' && node.value.trim() !== '' ? node.value.trim() : null;
}

export function validateFrontmatter(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const end = frontmatterEndLine(lines);
  if (end === -1) { return [issue(filePath, 1, 'frontmatter-missing', 'Missing required house-style YAML frontmatter.')]; }
  const doc = parseDocument(lines.slice(1, end).join('\n'));
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem !== undefined || !isMap(doc.contents)) {
    return [issue(filePath, 1, 'frontmatter-invalid', problem?.message ?? 'Frontmatter must be a YAML mapping.')];
  }
  const map = doc.contents;
  const issues: StandardIssue[] = [];
  for (const pair of map.items) {
    const key = isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : '';
    if (!ALLOWED_KEYS.has(key)) { issues.push(issue(filePath, 1, 'frontmatter-key', `Disallowed frontmatter key '${key}'.`)); }
  }
  for (const required of ['title', 'summary']) {
    if (scalarText(map, required) === null) { issues.push(issue(filePath, 1, 'frontmatter-required', `Frontmatter requires non-empty string '${required}'.`)); }
  }
  if (!ALLOWED_TYPES.has(scalarText(map, 'type') ?? '')) {
    issues.push(issue(filePath, 1, 'frontmatter-type', `Frontmatter 'type' must be one of: ${[...ALLOWED_TYPES].join(', ')}.`));
  }
  if (!ISO_DATETIME_RE.test(scalarText(map, 'created') ?? '')) {
    issues.push(issue(filePath, 1, 'frontmatter-created', "Frontmatter 'created' must be an ISO 8601 datetime with timezone offset or 'Z'."));
  }
  if (map.has('updated') && !ISO_DATETIME_RE.test(scalarText(map, 'updated') ?? '')) {
    issues.push(issue(filePath, 1, 'frontmatter-updated', "Frontmatter 'updated' must be an ISO 8601 datetime with timezone offset or 'Z'."));
  }
  if (map.has('visibility') && !ALLOWED_VISIBILITIES.has(scalarText(map, 'visibility') ?? '')) {
    issues.push(issue(filePath, 1, 'frontmatter-visibility', "Frontmatter 'visibility' must be public, internal, or private."));
  }
  if (map.has('status') && !ALLOWED_STATUSES.has(scalarText(map, 'status') ?? '')) {
    issues.push(issue(filePath, 1, 'frontmatter-status', "Frontmatter 'status' must be draft, accepted, or superseded."));
  }
  return issues;
}

export function checkUnwrappedProse(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let inComment = false;
  let prevProse = false;
  let prevHardBreak = false;
  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null) { if (isClosingFence(line, fence)) { fence = null; } prevProse = false; continue; }
    const opened = openFence(line);
    if (opened !== null) { fence = opened; prevProse = false; continue; }
    if (inComment) { if (line.includes('-->')) { inComment = false; } prevProse = false; continue; }
    if (/^\s*<!--/.test(line) && !line.includes('-->')) { inComment = true; prevProse = false; continue; }
    if (line.trim() === '' || NON_PROSE_RE.test(line)) { prevProse = false; prevHardBreak = false; continue; }
    if (prevProse && !prevHardBreak) {
      issues.push(issue(filePath, i + 1, 'unwrapped-prose', 'Wrapped multi-line paragraph; unwrap onto one line with wide-md.'));
    }
    prevProse = true;
    prevHardBreak = /(?: {2}|\\)$/.test(line);
  }
  return issues;
}

export function checkShellPrompts(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence === null) { fence = openFence(line); continue; }
    if (isClosingFence(line, fence)) { fence = null; continue; }
    if ((fence.lang === 'bash' || fence.lang === 'sh') && /^\s*\$\s/.test(line)) {
      issues.push(issue(filePath, i + 1, 'shell-prompt', `Copyable ${fence.lang} block must not contain a '$ ' prompt; use 'console' for transcripts.`));
    }
  }
  return issues;
}

function nextNonEmpty(lines: readonly string[], startIndex: number): string | null {
  for (let i = startIndex; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed !== '') { return trimmed; }
  }
  return null;
}

function verifyTableCaption(filePath: string, lines: readonly string[], endLine: number, issues: StandardIssue[]): void {
  const next = nextNonEmpty(lines, endLine);
  if (next === null || !/^_Table\b.+_$/.test(next)) {
    issues.push(issue(filePath, endLine, 'missing-caption', 'Missing italicized caption (_Table ..._) after table.'));
  }
}

export function checkCaptions(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let inTable = false;
  let tableHasSep = false;
  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        const kind = fence.lang === 'mermaid' ? 'Figure' : 'Listing';
        const next = nextNonEmpty(lines, i + 1);
        const re = kind === 'Figure' ? /^_Figure\b.+_$/ : /^_Listing\b.+_$/;
        if (next === null || !re.test(next)) {
          issues.push(issue(filePath, i + 1, 'missing-caption', `Missing italicized caption (_${kind} ..._) after ${fence.lang || 'code'} block.`));
        }
        fence = null;
      }
      continue;
    }
    const opened = openFence(line);
    if (opened !== null) {
      if (inTable && tableHasSep) { verifyTableCaption(filePath, lines, i, issues); }
      inTable = false;
      tableHasSep = false;
      fence = opened;
      continue;
    }
    if (/^\s*\|/.test(line)) { inTable = true; if (TABLE_SEP_RE.test(line)) { tableHasSep = true; } continue; }
    if (inTable) {
      if (tableHasSep) { verifyTableCaption(filePath, lines, i, issues); }
      inTable = false;
      tableHasSep = false;
    }
  }
  if (inTable && tableHasSep) { verifyTableCaption(filePath, lines, lines.length, issues); }
  return issues;
}

function walkMarkdown(root: string, dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) { files.push(...walkMarkdown(root, full)); }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relative(root, full).replace(/\\/g, '/'));
    }
  }
  return files;
}

function collectMarkdownFiles(root: string): readonly string[] {
  const git = spawnSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' });
  if (git.status === 0 && git.stdout.trim() !== '') { return git.stdout.trim().split('\n').filter(Boolean).sort(); }
  return walkMarkdown(root, root).sort();
}

function resolveChangedBase(root: string, explicitBase: string | undefined): string | null {
  if (explicitBase !== undefined && explicitBase !== '') { return explicitBase; }
  const ghBase = process.env['GITHUB_BASE_REF'];
  if (ghBase === undefined || ghBase === '') { return null; }
  const ref = `origin/${ghBase}`;
  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: root, encoding: 'utf8' });
  return verify.status === 0 ? ref : null;
}

function detectChangedDocs(root: string, baseRef: string): ChangedDocs {
  const mb = spawnSync('git', ['merge-base', baseRef, 'HEAD'], { cwd: root, encoding: 'utf8' });
  const compareRef = mb.status === 0 && mb.stdout.trim() !== '' ? mb.stdout.trim() : baseRef;
  const diff = spawnSync('git', ['diff', '--name-status', '--diff-filter=AM', compareRef], { cwd: root, encoding: 'utf8' });
  const added: string[] = [];
  const modified: string[] = [];
  if (diff.status !== 0) { return { added, modified }; }
  for (const line of diff.stdout.trim().split('\n')) {
    const [status, filePath] = line.split('\t');
    if (filePath === undefined || !isMaintainedDoc(filePath)) { continue; }
    if (status === 'A') { added.push(filePath); }
    if (status === 'M') { modified.push(filePath); }
  }
  return { added, modified };
}

function checkWithWideMd(root: string, eligibleFiles: readonly string[]): readonly StandardIssue[] {
  if (eligibleFiles.length === 0) { return []; }
  const run = spawnSync('wide-md', ['--check', ...eligibleFiles], { cwd: root, encoding: 'utf8' });
  if (run.error !== undefined || run.status === 0) { return []; }
  return [issue('.', 1, 'wide-md', (run.stderr || run.stdout || 'wide-md --check failed').trim())];
}

export function checkMarkdownStandards(options: CheckOptions): readonly StandardIssue[] {
  const issues: StandardIssue[] = [];
  const eligible: string[] = [];
  const contents = new Map<string, string>();
  for (const rel of collectMarkdownFiles(options.root)) {
    const text = readFileSync(join(options.root, rel), 'utf8');
    contents.set(rel, text);
    if (requiresFrontmatter(rel)) { issues.push(...validateFrontmatter(rel, text)); }
    if (!isExemptPath(rel)) { eligible.push(rel); issues.push(...checkUnwrappedProse(rel, text)); }
  }
  if (options.runWideMd !== false) { issues.push(...checkWithWideMd(options.root, eligible)); }
  const baseRef = options.changedDocs === undefined ? resolveChangedBase(options.root, options.changedBase) : null;
  const changed = options.changedDocs ?? (baseRef !== null ? detectChangedDocs(options.root, baseRef) : null);
  if (changed !== null) {
    for (const rel of [...changed.added, ...changed.modified].filter(isMaintainedDoc)) {
      issues.push(...checkShellPrompts(rel, contents.get(rel) ?? readFileSync(join(options.root, rel), 'utf8')));
    }
    for (const rel of changed.added.filter(isMaintainedDoc)) {
      issues.push(...checkCaptions(rel, contents.get(rel) ?? readFileSync(join(options.root, rel), 'utf8')));
    }
  }
  return issues;
}

function isMainModule(invokedPath: string | undefined): boolean {
  if (invokedPath === undefined) { return false; }
  try { return realpathSync(resolve(invokedPath)) === realpathSync(SELF_PATH); }
  catch { return resolve(invokedPath) === SELF_PATH; }
}

if (isMainModule(process.argv[1])) {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf('--changed-base');
  const changedBase = idx !== -1 ? argv[idx + 1] : undefined;
  const root = process.cwd();
  const issues = checkMarkdownStandards(changedBase === undefined ? { root } : { root, changedBase });
  if (issues.length === 0) { process.stdout.write('Markdown standards check passed.\n'); process.exit(0); }
  for (const item of issues) { process.stderr.write(`${item.filePath}:${item.line} [${item.rule}] ${item.message}\n`); }
  process.stderr.write(`Markdown standards check failed: ${issues.length} issue(s).\n`);
  process.exit(1);
}
