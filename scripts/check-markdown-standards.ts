#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateFrontmatter } from './markdown-standards/FrontmatterValidator.ts';
import { checkCaptions, checkShellPrompts, checkUnwrappedProse } from './markdown-standards/MarkdownBlockRules.ts';
import {
  createIssue,
  isExemptPath,
  isMaintainedDoc,
  requiresFrontmatter,
} from './markdown-standards/MarkdownStandardsTypes.ts';
import type { ChangedDocs, CheckOptions, StandardIssue } from './markdown-standards/MarkdownStandardsTypes.ts';

export {
  checkCaptions,
  checkShellPrompts,
  checkUnwrappedProse,
  isExemptPath,
  isMaintainedDoc,
  requiresFrontmatter,
  validateFrontmatter,
};
export type { ChangedDocs, CheckOptions, StandardIssue };

const SELF_PATH = fileURLToPath(import.meta.url);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'coverage', 'dist']);
const TWO_PATH_STATUS_RE = /^[RC]/;

type BaseResolution =
  | Readonly<{ readonly kind: 'none' }>
  | Readonly<{ readonly kind: 'ref'; readonly ref: string }>
  | Readonly<{ readonly kind: 'error'; readonly issue: StandardIssue }>;

type ChangedDetection =
  | Readonly<{ readonly kind: 'ok'; readonly docs: ChangedDocs }>
  | Readonly<{ readonly kind: 'error'; readonly issue: StandardIssue }>;

type CliParseResult =
  | Readonly<{ readonly kind: 'ok'; readonly changedBase?: string }>
  | Readonly<{ readonly kind: 'error'; readonly message: string }>;

function isEnoentError(err: Error): boolean {
  return 'code' in err && err.code === 'ENOENT';
}

function readFileIfPresent(absPath: string): string | null {
  if (!existsSync(absPath)) {
    return null;
  }
  try {
    return readFileSync(absPath, 'utf8');
  } catch (err) {
    if (err instanceof Error && isEnoentError(err)) {
      return null;
    }
    throw err;
  }
}

function walkMarkdown(root: string, dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        files.push(...walkMarkdown(root, full));
      }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relative(root, full).replace(/\\/g, '/'));
    }
  }
  return files;
}

function collectMarkdownFiles(root: string): readonly string[] {
  const git = spawnSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8' });
  const tracked = git.status === 0 ? git.stdout.split('\0').filter(Boolean) : [];
  if (tracked.length > 0) {
    return tracked.sort();
  }
  return walkMarkdown(root, root).sort();
}

function verifyGitRef(root: string, ref: string): boolean {
  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' });
  return verify.status === 0;
}

function resolveChangedBase(root: string, explicitBase: string | undefined): BaseResolution {
  if (explicitBase !== undefined) {
    if (explicitBase.trim() === '' || !verifyGitRef(root, explicitBase)) {
      return { kind: 'error', issue: createIssue('.', 1, 'changed-base-invalid', `Unable to resolve --changed-base ref '${explicitBase}'.`) };
    }
    return { kind: 'ref', ref: explicitBase };
  }
  const ghBase = process.env['GITHUB_BASE_REF'];
  if (ghBase === undefined || ghBase.trim() === '') {
    return { kind: 'none' };
  }
  const ref = `origin/${ghBase.trim()}`;
  if (!verifyGitRef(root, ref)) {
    return { kind: 'error', issue: createIssue('.', 1, 'changed-base-invalid', `GITHUB_BASE_REF is set to '${ghBase}', but '${ref}' could not be resolved.`) };
  }
  return { kind: 'ref', ref };
}

/**
 * Reads `git diff --name-status -z` output. Each record is a status field and
 * one path, or a rename or copy status and two paths (source, then target).
 * NUL separators keep each path literal: without `-z`, Git quotes a path that
 * holds non-ASCII or control characters.
 */
function parseNameStatusRecords(stdout: string): ChangedDocs {
  const fields = stdout.split('\0');
  const added: string[] = [];
  const modified: string[] = [];
  let index = 0;
  while (index < fields.length) {
    const status = fields[index] ?? '';
    const pathCount = TWO_PATH_STATUS_RE.test(status) ? 2 : 1;
    const target = fields[index + pathCount];
    index += pathCount + 1;
    if (target === undefined || !isMaintainedDoc(target)) { continue; }
    if (status.startsWith('A') || status.startsWith('C')) {
      added.push(target);
    } else if (status.startsWith('M') || status.startsWith('R')) {
      modified.push(target);
    }
  }
  return { added, modified };
}

function detectChangedDocs(root: string, baseRef: string): ChangedDetection {
  const mb = spawnSync('git', ['merge-base', baseRef, 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (mb.status !== 0 || mb.stdout.trim() === '') {
    return { kind: 'error', issue: createIssue('.', 1, 'changed-base-invalid', `Unable to compute git merge-base between '${baseRef}' and HEAD.`) };
  }
  const compareRef = mb.stdout.trim();
  const diff = spawnSync(
    'git',
    ['diff', '--name-status', '-z', '--find-renames', '--find-copies', '--diff-filter=AMRC', compareRef],
    { cwd: root, encoding: 'utf8' },
  );
  if (diff.status !== 0) {
    const detail = (diff.stderr || 'git diff failed').trim();
    return { kind: 'error', issue: createIssue('.', 1, 'changed-base-invalid', `git diff against '${baseRef}' failed: ${detail}`) };
  }
  return { kind: 'ok', docs: parseNameStatusRecords(diff.stdout) };
}

export function checkWithWideMd(
  root: string,
  eligibleFiles: readonly string[],
  wideMdCommand = 'wide-md',
): readonly StandardIssue[] {
  if (eligibleFiles.length === 0) {
    return [];
  }
  const run = spawnSync(wideMdCommand, ['--check', ...eligibleFiles], { cwd: root, encoding: 'utf8' });
  if (run.error !== undefined) {
    if (isEnoentError(run.error)) {
      return [];
    }
    return [createIssue('.', 1, 'wide-md-error', `Failed to run '${wideMdCommand}': ${run.error.message}`)];
  }
  if (run.status === 0) {
    return [];
  }
  return [createIssue('.', 1, 'wide-md', (run.stderr || run.stdout || 'wide-md --check failed').trim())];
}

export function checkMarkdownStandards(options: CheckOptions): readonly StandardIssue[] {
  const issues: StandardIssue[] = [];
  const eligible: string[] = [];
  const contents = new Map<string, string>();
  for (const rel of collectMarkdownFiles(options.root)) {
    const text = readFileIfPresent(join(options.root, rel));
    if (text === null) { continue; }
    contents.set(rel, text);
    if (requiresFrontmatter(rel)) { issues.push(...validateFrontmatter(rel, text)); }
    if (!isExemptPath(rel)) {
      eligible.push(rel);
      issues.push(...checkUnwrappedProse(rel, text));
    }
  }
  if (options.runWideMd !== false) {
    issues.push(...checkWithWideMd(options.root, eligible, options.wideMdCommand));
  }
  let changed: ChangedDocs | null = options.changedDocs ?? null;
  if (changed === null) {
    const base = resolveChangedBase(options.root, options.changedBase);
    if (base.kind === 'error') {
      issues.push(base.issue);
      return issues;
    }
    if (base.kind === 'ref') {
      const detected = detectChangedDocs(options.root, base.ref);
      if (detected.kind === 'error') {
        issues.push(detected.issue);
        return issues;
      }
      changed = detected.docs;
    }
  }
  if (changed !== null) {
    for (const rel of [...changed.added, ...changed.modified].filter(isMaintainedDoc)) {
      const text = contents.get(rel) ?? readFileIfPresent(join(options.root, rel));
      if (text !== null) { issues.push(...checkShellPrompts(rel, text)); }
    }
    for (const rel of changed.added.filter(isMaintainedDoc)) {
      const text = contents.get(rel) ?? readFileIfPresent(join(options.root, rel));
      if (text !== null) { issues.push(...checkCaptions(rel, text)); }
    }
  }
  return issues;
}

export function parseCliArgs(argv: readonly string[]): CliParseResult {
  let changedBase: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--changed-base') {
      const next = argv[i + 1];
      if (next === undefined || next.trim() === '' || next.startsWith('-')) {
        return { kind: 'error', message: '--changed-base requires a non-empty git ref value.' };
      }
      changedBase = next;
      i += 1;
    } else if (arg.startsWith('--changed-base=')) {
      const value = arg.slice('--changed-base='.length);
      if (value.trim() === '' || value.startsWith('-')) {
        return { kind: 'error', message: '--changed-base requires a non-empty git ref value.' };
      }
      changedBase = value;
    } else {
      return { kind: 'error', message: `Unknown argument '${arg}'.` };
    }
  }
  return changedBase === undefined ? { kind: 'ok' } : { kind: 'ok', changedBase };
}

function isMainModule(invokedPath: string | undefined): boolean {
  if (invokedPath === undefined) { return false; }
  try { return realpathSync(resolve(invokedPath)) === realpathSync(SELF_PATH); }
  catch { return resolve(invokedPath) === SELF_PATH; }
}

if (isMainModule(process.argv[1])) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.kind === 'error') {
    process.stderr.write(`Markdown standards check failed: ${parsed.message}\n`);
    process.exit(1);
  }
  const root = process.cwd();
  const issues = checkMarkdownStandards(
    parsed.changedBase === undefined ? { root } : { root, changedBase: parsed.changedBase },
  );
  if (issues.length === 0) {
    process.stdout.write('Markdown standards check passed.\n');
    process.exit(0);
  }
  for (const item of issues) {
    process.stderr.write(`${item.filePath}:${item.line} [${item.rule}] ${item.message}\n`);
  }
  process.stderr.write(`Markdown standards check failed: ${issues.length} issue(s).\n`);
  process.exit(1);
}
