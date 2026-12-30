import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findStorageOwnershipViolations } from '../../../scripts/check-storage-ownership.ts';
import StorageOwnershipTriggers from '../../../scripts/StorageOwnershipTriggers.ts';
import {
  FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS,
  FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS,
  FORBIDDEN_STORAGE_MODULES,
  RAW_GIT_OBJECT_WRITE_COMMANDS,
  REMOVED_PRODUCTION_IDENTIFIERS,
  REMOVED_PRODUCTION_SYMBOLS,
} from '../../../scripts/storage-ownership-policy.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'storage-ownership-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  for (const entry of ['index.ts', 'advanced.ts', 'diagnostics.ts', 'charts.ts', 'testing.ts']) {
    if (!(entry in files)) writeFileSync(join(root, entry), 'export {};\n');
  }
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'src', 'domain'), { recursive: true });
  mkdirSync(join(root, 'src', 'ports'), { recursive: true });
  return root;
}

describe('storage ownership triggers', () => {
  // Oracle: every policy token can produce a violation, so text that holds one
  // must be parsed. The policy sets are the source of the tokens.
  it.each([
    ...REMOVED_PRODUCTION_SYMBOLS, ...REMOVED_PRODUCTION_IDENTIFIERS,
    ...FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS, ...RAW_GIT_OBJECT_WRITE_COMMANDS,
    ...FORBIDDEN_STORAGE_MODULES, 'Reflect',
  ])('selects production text that holds %s', (token) => {
    expect(StorageOwnershipTriggers.production().selects(`const value = 1; // ${token}\n`)).toBe(true);
  });

  it.each([...FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS, ...FORBIDDEN_STORAGE_MODULES])(
    'selects domain text that holds %s', (token) => {
      expect(StorageOwnershipTriggers.domain().selects(`const value = 1; // ${token}\n`)).toBe(true);
    },
  );

  // Oracle: an escape can spell a token that the raw text does not hold, so
  // any backslash selects the text.
  it.each(['class \\u0052ootSet {}', "run('hash\\x2dobject');", "import '@git-stunts/git\\u002dcas';"])(
    'selects text with an escape: %s', (text) => {
      expect(StorageOwnershipTriggers.production().selects(text)).toBe(true);
      expect(StorageOwnershipTriggers.domain().selects(text)).toBe(true);
    },
  );

  it('skips text that holds no token and no escape', () => {
    const text = 'export const total = (a: number, b: number): number => a + b;\n';
    expect(StorageOwnershipTriggers.production().selects(text)).toBe(false);
    expect(StorageOwnershipTriggers.domain().selects(text)).toBe(false);
  });

  it('skips a domain-only identifier outside the domain roots', () => {
    expect(StorageOwnershipTriggers.production().selects('export function readBlob() {}\n')).toBe(false);
  });
});

describe('whole-tree scan with triggers', () => {
  it('still finds escaped and plain violations beside clean files', () => {
    const root = tree({
      'src/clean.ts': 'export const total = 1;\n',
      'src/application/escaped.ts': 'export class \\u0052ootSet {}\n',
      'src/domain/port.ts': 'export interface Leak { writeBlob(): void }\n',
      'bin/raw.ts': "run(['hash-object', '-w']);\n",
    });
    expect(findStorageOwnershipViolations(root)).toEqual([
      'bin/raw.ts invokes raw Git object writer hash-object',
      'src/application/escaped.ts implements forbidden CAS/cache management RootSet',
      'src/domain/port.ts exposes raw storage capability writeBlob',
    ]);
  });

  it('finds a script and a package entry point that open plumbing themselves (#1041)', () => {
    const root = tree({
      'scripts/migration/open.ts': "import Plumbing from '@git-stunts/plumbing';\n",
      'testing.ts': "import Store from '@git-stunts/git-cas';\nexport const store = await Store.open();\n",
    });
    expect(findStorageOwnershipViolations(root)).toEqual([
      'scripts/migration/open.ts imports what opens plumbing; use openGitPlumbing',
      'testing.ts imports @git-stunts/git-cas outside the storage adapter composition root',
      'testing.ts lets git-cas open plumbing; give it openGitPlumbing',
    ]);
  });
});
