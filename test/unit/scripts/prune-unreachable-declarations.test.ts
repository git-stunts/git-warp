import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pruneUnreachableDeclarations from '../../../scripts/package-payload/PruneUnreachableDeclarations.ts';

const roots: string[] = [];

/** Writes five entrypoints that export `Public`, and the given private declaration files. */
function fixture(files: Readonly<Record<string, string>>, entry = "export { default as Public } from './src/public.ts';\n"): string {
  const root = mkdtempSync(join(tmpdir(), 'reachable-declarations-'));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  for (const name of ['index', 'advanced', 'diagnostics', 'charts', 'testing']) {
    writeFileSync(join(root, `${name}.d.ts`), entry);
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, `src/${name}.d.ts`), text);
  return root;
}

function pruned(files: Readonly<Record<string, string>>): string {
  const root = fixture(files);
  pruneUnreachableDeclarations(root);
  return declarationText(root, 'public');
}

function declarationText(root: string, name: string): string {
  return readFileSync(join(root, `src/${name}.d.ts`), 'utf8');
}

/** The text of each file under `root`, by its path. */
function contentOf(root: string): ReadonlyMap<string, string> {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) => statSync(join(root, path)).isFile()).sort();
  return new Map(files.map((path) => [path, readFileSync(join(root, path), 'utf8')]));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('pruneUnreachableDeclarations', () => {
  it('keeps the types that a reached member names and drops the rest of each file', () => {
    const root = fixture({
      public: [
        "import Used, { type Part, type Spare } from './used.ts';",
        "import type Private from './private.ts';",
        '/** Shown to a consumer. */',
        'export default class Public {',
        '    private readonly secret;',
        '    /** Also shown. */',
        '    used(part: Part): Used;',
        '}',
        'export declare function internal(value: Private, spare: Spare): void;',
        '',
      ].join('\n'),
      used: 'type Local = string;\nexport type Part = Local;\nexport type Spare = number;\nexport default class Used {\n}\n',
      private: 'export default class Private {\n}\n',
    });
    pruneUnreachableDeclarations(root);
    expect(declarationText(root, 'public')).toBe([
      "import Used, { type Part } from './used.ts';",
      '/** Shown to a consumer. */',
      'export default class Public {',
      '    private readonly secret;',
      '    /** Also shown. */',
      '    used(part: Part): Used;',
      '}',
      '',
    ].join('\n'));
    expect(declarationText(root, 'used'))
      .toBe('type Local = string;\nexport type Part = Local;\nexport default class Used {\n}\n');
    expect(existsSync(join(root, 'src/private.d.ts'))).toBe(false);
  });

  it('follows renamed re-exports and default assignments, and drops the names beside them', () => {
    const files = {
      public: "import type { Alias } from './barrel.ts';\ndeclare const value: Alias;\nexport default value;\n",
      barrel: "export type { Real as Alias, Other } from './real.ts';\nexport { default as Unused } from './unused.ts';\n",
      real: 'interface Real {\n    id: string;\n}\ninterface Other {\n}\nexport { Real, Other };\n',
      unused: 'export default class Unused {\n}\n',
    };
    const root = fixture(files);
    pruneUnreachableDeclarations(root);
    expect(declarationText(root, 'public')).toBe(files.public);
    expect(declarationText(root, 'barrel')).toBe("export type { Real as Alias } from './real.ts';\n");
    expect(declarationText(root, 'real')).toBe('interface Real {\n    id: string;\n}\nexport { Real };\n');
  });

  it('keeps library references, side-effect imports and module markers, and drops only the doc blocks no editor shows', () => {
    expect(pruned({
      public: [
        '/// <reference lib="esnext.disposable" />',
        '/** File header. */',
        "import './ambient.ts';",
        '/** Older block. */',
        '/** Class block. */',
        'export default class Public {',
        '}',
        'export {};',
        '',
      ].join('\n'),
      ambient: 'export {};\n',
    })).toBe([
      '/// <reference lib="esnext.disposable" />',
      "import './ambient.ts';",
      '/** Class block. */',
      'export default class Public {',
      '}',
      'export {};',
      '',
    ].join('\n'));
  });

  it('drops a default import that only an unreached declaration names', () => {
    expect(pruned({
      public: [
        "import Hidden, { type Shown } from './both.ts';",
        'export default class Public {',
        '    shown: Shown;',
        '}',
        'export declare const hidden: Hidden;',
      ].join('\n'),
      both: 'export type Shown = string;\nexport default class Hidden {\n}\n',
    })).toBe("import { type Shown } from './both.ts';\nexport default class Public {\n    shown: Shown;\n}\n");
  });

  it('keeps a declaration that only a doc link of a reached member names', () => {
    const text = [
      'export declare const LIMIT = 8;',
      'export default class Public {',
      '    /** At most {@link LIMIT}. */',
      '    size: number;',
      '}',
      '',
    ].join('\n');
    expect(pruned({ public: text })).toBe(text);
  });

  it('leaves every entrypoint file as the compiler emitted it', () => {
    const entry = "/** @module Entry header. */\nexport { default as Public } from './src/public.ts';\n";
    const root = fixture({ public: 'export default class Public {\n}\n' }, entry);
    pruneUnreachableDeclarations(root);
    expect(readFileSync(join(root, 'index.d.ts'), 'utf8')).toBe(entry);
  });

  it.each([
    ['a star export', "export * from './other.ts';\nexport default class Public {\n}\n"],
    ['a namespace import', "import * as other from './other.ts';\nexport default class Public {\n    other: other.Other;\n}\n"],
    ['an import type', "export default class Public {\n    other: import('./other.ts').Other;\n}\n"],
    ['a global augmentation', 'declare global {\n    interface Added {\n    }\n}\nexport default class Public {\n}\n'],
    ['a module augmentation', "declare module './other.ts' {\n    interface Other {\n        added: string;\n    }\n}\nexport default class Public {\n}\n"],
  ])('refuses %s, which the walk does not follow, before it writes a file', (_shape, text) => {
    const root = fixture({ public: text, other: 'export interface Other {\n}\nexport interface Extra {\n}\n' });
    const before = contentOf(root);
    expect(before.size).toBe(8);
    expect(() => pruneUnreachableDeclarations(root)).toThrow('refusing to prune');
    expect(contentOf(root)).toEqual(before);
  });
});
