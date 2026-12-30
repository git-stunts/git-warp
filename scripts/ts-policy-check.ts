#!/usr/bin/env node

/**
 * TS policy checker — IRONCLAD M9 enforcement gate.
 *
 * Enforces type safety rules across source files (src/, bin/, scripts/) and
 * public type declarations (index.d.ts).
 *
 * Zero-tolerance rules: @ts-ignore, z.any(), TODO(ts-cleanup), `any` in index.d.ts.
 * Ratcheted rules (contracts/any-fence.json): JSDoc `{any}`, `{*}`, embedded `*`.
 *
 * Absent optional inputs: a missing scan root, fence, or index.d.ts is skipped.
 * An input that exists but cannot be read, listed, or validated fails the gate.
 */

import { realpathSync, type Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PolicyFence } from './type-policy/PolicyFence.ts';
import { PolicyInputError } from './type-policy/PolicyInputError.ts';
import { readPolicyInput } from './type-policy/readPolicyInput.ts';

const SELF_PATH = fileURLToPath(import.meta.url);
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const DIRS = ['src', 'bin', 'scripts'];
const SELF = relative(ROOT, SELF_PATH);

export const TS_EXTENSIONS: readonly string[] = ['.ts', '.mts', '.cts'];
export const SOURCE_EXTENSIONS: readonly string[] = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];

export function isTypeScriptSourceFile(fileName: string): boolean {
  return TS_EXTENSIONS.some((ext) => fileName.endsWith(ext));
}

export function isPolicySourceFile(fileName: string): boolean {
  return SOURCE_EXTENSIONS.some((ext) => fileName.endsWith(ext));
}

/** The value that a read gave; its failure is thrown. */
function required<T>(input: T | PolicyInputError): T {
  if (input instanceof PolicyInputError) {
    throw input;
  }
  return input;
}

async function readEntries(dir: string): Promise<Dirent[] | PolicyInputError> {
  return await readPolicyInput(dir, () => readdir(dir, { withFileTypes: true }));
}

/** A directory listed by its parent must be readable. */
async function listDirectory(dir: string): Promise<Dirent[]> {
  return required(await readEntries(dir));
}

/** A scan root is optional: an absent one has no entries. */
async function listScanRoot(dir: string): Promise<Dirent[]> {
  const entries = await readEntries(dir);
  return entries instanceof PolicyInputError && entries.absent ? [] : required(entries);
}

async function readInput(path: string): Promise<string> {
  return required(await readPolicyInput(path, () => readFile(path, 'utf8')));
}

async function isPresent(path: string): Promise<boolean> {
  const found = await readPolicyInput(path, () => stat(path));
  if (found instanceof PolicyInputError && found.absent) {
    return false;
  }
  required(found);
  return true;
}

/** The policy source files among `entries` of `dir` and in every directory below it. */
async function* walkSourceFiles(dir: string, entries: readonly Dirent[]): AsyncGenerator<string> {
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkSourceFiles(full, await listDirectory(full));
    } else if (isPolicySourceFile(entry.name)) {
      yield full;
    }
  }
}

// ── Rule patterns ──────────────────────────────────────────────────────────

const JSDOC_TAGS = '@(?:type|param|returns|return|property|prop|typedef|callback|template)';
const TS_IGNORE_RE = /@ts-ignore\b/;
const ZOD_ANY_RE = /z\.any\(\)/;
const TODO_CLEANUP_RE = /TODO\(ts-cleanup\)/;
const JSDOC_ANY_RE = new RegExp(`${JSDOC_TAGS}\\s+\\{[^}]*\\bany\\b`);
const JSDOC_BARE_STAR_RE = new RegExp(`${JSDOC_TAGS}\\s+\\{\\s*\\*\\s*\\}`);
const JSDOC_EMBEDDED_STAR_RE = new RegExp(
  `(?:${JSDOC_TAGS})\\s.*(?:<[^>]*\\*[^>]*>|\\{\\[[^\\]]+\\]:\\s*\\*\\s*\\})`
);

export type PolicyRuleCounts = {
  readonly tsIgnore: number;
  readonly zodAny: number;
  readonly todoCleanup: number;
  readonly jsdocAny: number;
  readonly jsdocBareStar: number;
  readonly jsdocEmbeddedStar: number;
};

export type SourceScanResult = {
  readonly scannedFiles: number;
  readonly tsFiles: number;
  readonly hard: string[];
  readonly ratcheted: string[];
  readonly ruleCounts: PolicyRuleCounts;
};

export type PolicyCheckRun = SourceScanResult & {
  readonly dtsViolations: string[];
  readonly exitCode: number;
  readonly stdout: string[];
  readonly stderr: string[];
};

async function loadFence(root: string): Promise<PolicyFence | null> {
  const fencePath = join(root, 'contracts', 'any-fence.json');
  if (!(await isPresent(fencePath))) {
    return null;
  }
  return PolicyFence.parse(fencePath, await readInput(fencePath));
}

export async function checkSourceFiles(root: string): Promise<SourceScanResult> {
  const hard: string[] = [];
  const ratcheted: string[] = [];
  let scannedFiles = 0;
  let tsFiles = 0;
  let tsIgnore = 0;
  let zodAny = 0;
  let todoCleanup = 0;
  let jsdocAny = 0;
  let jsdocBareStar = 0;
  let jsdocEmbeddedStar = 0;

  for (const dir of DIRS) {
    const scanRoot = join(root, dir);
    for await (const filePath of walkSourceFiles(scanRoot, await listScanRoot(scanRoot))) {
      const rel = relative(root, filePath);
      if (rel === SELF) {
        continue;
      }
      scannedFiles += 1;
      if (isTypeScriptSourceFile(rel)) {
        tsFiles += 1;
      }
      const lines = (await readInput(filePath)).split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const loc = `${rel}:${i + 1}`;
        if (TS_IGNORE_RE.test(line)) {
          tsIgnore += 1;
          hard.push(`${loc}: @ts-ignore (use @ts-expect-error)`);
        }
        if (ZOD_ANY_RE.test(line)) {
          zodAny += 1;
          hard.push(`${loc}: z.any() (use z.custom() or z.unknown())`);
        }
        if (TODO_CLEANUP_RE.test(line)) {
          todoCleanup += 1;
          hard.push(`${loc}: TODO(ts-cleanup) tag`);
        }
        if (JSDOC_ANY_RE.test(line)) {
          jsdocAny += 1;
          ratcheted.push(`${loc}: 'any' in JSDoc type`);
        }
        if (JSDOC_BARE_STAR_RE.test(line)) {
          jsdocBareStar += 1;
          ratcheted.push(`${loc}: bare {star} in JSDoc type`);
        }
        if (JSDOC_EMBEDDED_STAR_RE.test(line)) {
          jsdocEmbeddedStar += 1;
          ratcheted.push(`${loc}: embedded star in JSDoc generic`);
        }
      }
    }
  }

  return {
    scannedFiles,
    tsFiles,
    hard,
    ratcheted,
    ruleCounts: { tsIgnore, zodAny, todoCleanup, jsdocAny, jsdocBareStar, jsdocEmbeddedStar },
  };
}

/** Strips inline `//` and same-line block comments before token scanning. */
export function stripInlineComments(line: string): string {
  return line
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*$/, '');
}

/** Finds `any` violations in public declarations after removing inline comments. */
export function findDeclarationAnyViolations(content: string, fileName = 'index.d.ts'): string[] {
  const violations: string[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = stripInlineComments(lines[i] ?? '');
    const trimmed = line.trim();
    if (
      trimmed.startsWith('*') ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('/**') ||
      trimmed.startsWith('/*') ||
      trimmed === '*/'
    ) {
      continue;
    }
    if (/\bany\b/.test(line)) {
      violations.push(`${fileName}:${i + 1}: 'any' in type declaration`);
    }
  }
  return violations;
}

async function checkDeclarations(root: string): Promise<string[]> {
  const dtsPath = join(root, 'index.d.ts');
  if (!(await isPresent(dtsPath))) {
    return [];
  }
  return findDeclarationAnyViolations(await readInput(dtsPath), 'index.d.ts');
}

export async function runPolicyCheck(root: string): Promise<PolicyCheckRun> {
  const [sourceScan, dtsViolations, fence] =
    await Promise.all([checkSourceFiles(root), checkDeclarations(root), loadFence(root)]);
  const stdout: string[] = [
    `IRONCLAD M9 — scanned ${sourceScan.scannedFiles} source file(s) (${sourceScan.tsFiles} TypeScript).`,
  ];
  const stderr: string[] = [];
  let failed = false;
  const allHard = [...sourceScan.hard, ...dtsViolations];

  if (allHard.length > 0) {
    stderr.push('IRONCLAD M9 — HARD violations (zero tolerance):\n');
    for (const v of allHard) {
      stderr.push(`  ${v}`);
    }
    stderr.push(`\n  ${allHard.length} violation(s). Fix ALL.\n`);
    failed = true;
  }

  const count = sourceScan.ratcheted.length;
  const ceiling = fence ? fence.wildcardCount : null;
  if (ceiling !== null) {
    if (count > ceiling) {
      stderr.push('IRONCLAD M9 — RATCHET BREACH: wildcard count INCREASED\n');
      stderr.push(`  Fence ceiling : ${ceiling}`);
      stderr.push(`  Current count : ${count} (+${count - ceiling} new)\n`);
      for (const v of sourceScan.ratcheted) {
        stderr.push(`  ${v}`);
      }
      stderr.push('\n  New wildcards detected. Remove them or the push is blocked.\n');
      failed = true;
    } else if (count < ceiling) {
      stdout.push(`IRONCLAD M9 — ratchet: ${count}/${ceiling} wildcards (reduced by ${ceiling - count})`);
      stdout.push(`  Update contracts/any-fence.json → "wildcardCount": ${count}\n`);
    } else {
      stdout.push(`IRONCLAD M9 — ratchet: ${count}/${ceiling} wildcards (holding)`);
    }
  } else {
    stdout.push(`IRONCLAD M9 — wildcard count: ${count} (no fence — create contracts/any-fence.json to lock)`);
  }

  if (!failed) {
    stdout.push('IRONCLAD M9 — type policy gate passed.');
  }

  return { ...sourceScan, dtsViolations, exitCode: failed ? 1 : 0, stdout, stderr };
}

export type PolicyCliIo = Readonly<{
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}>;

export function isMainModule(invokedPath: string | undefined): boolean {
  if (invokedPath === undefined) {
    return false;
  }
  const resolvedPath = resolve(invokedPath);
  try {
    return realpathSync(resolvedPath) === realpathSync(SELF_PATH);
  } catch {
    return resolvedPath === SELF_PATH;
  }
}

export async function runPolicyCli(root: string, io: PolicyCliIo): Promise<number> {
  let result: PolicyCheckRun;
  try {
    result = await runPolicyCheck(root);
  } catch (cause) {
    if (!(cause instanceof PolicyInputError)) {
      throw cause;
    }
    io.error(`IRONCLAD M9 — cannot run the gate: ${cause.message}`);
    return 1;
  }
  for (const line of result.stdout) {
    io.log(line);
  }
  for (const line of result.stderr) {
    io.error(line);
  }
  return result.exitCode;
}

/* v8 ignore next 3 -- CLI entrypoint exercised by subprocess tests */
if (isMainModule(process.argv[1])) {
  process.exitCode = await runPolicyCli(ROOT, { log: console.log, error: console.error });
}
