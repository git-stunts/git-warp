import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import packageDeclarationDiagnostics from '../../../scripts/package-payload/PackageDeclarationDiagnostics.ts';
import TypeScriptLibraryFiles from '../../../scripts/package-payload/TypeScriptLibraryFiles.ts';

const OPTIONS: ts.CompilerOptions = Object.freeze({ noEmit: true, types: [], lib: ['lib.esnext.d.ts'] });
const LIBRARY_DIRECTORY = dirname(ts.getDefaultLibFilePath(OPTIONS));
const BROKEN = 'declare const broken: Missing;';
const NO_DEFAULT_LIB = '/// <reference no-default-lib="true"/>\n/// <reference lib="esnext"/>\n';

/** A program whose root files are served from memory; every other file comes from disk. */
function programOf(files: ReadonlyMap<string, string>): ts.Program {
  const host = ts.createCompilerHost(OPTIONS);
  const read = host.getSourceFile.bind(host);
  const exists = host.fileExists.bind(host);
  host.fileExists = (name) => files.has(name) || exists(name);
  host.getSourceFile = (name, version, onError) => {
    const text = files.get(name);
    return text === undefined ? read(name, version, onError) : ts.createSourceFile(name, text, version);
  };
  return ts.createProgram([...files.keys()], OPTIONS, host);
}

function sourceOf(program: ts.Program, name: string): ts.SourceFile {
  const source = program.getSourceFile(name);
  if (source === undefined) throw new Error(`fixture file ${name} is not in the program`);
  return source;
}

function mentionsMissing(diagnostics: readonly ts.Diagnostic[], name: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.file?.fileName === name
    && ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').includes('Missing'));
}

describe('TypeScript library files', () => {
  it('contains the lib files that the compiler loads', () => {
    const program = programOf(new Map([['/fixture/index.d.ts', 'export declare const value: string;']]));
    const library = new TypeScriptLibraryFiles(OPTIONS);
    const loaded = program.getSourceFiles().filter((source) => source.fileName.startsWith(LIBRARY_DIRECTORY));
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.every((source) => library.contains(source))).toBe(true);
    expect(library.contains(sourceOf(program, '/fixture/index.d.ts'))).toBe(false);
  });

  // Oracle: TypeScript 5.9 reports a no-default-lib dependency as a default
  // library file. The directive alone does not make it one of TypeScript's own
  // library files.
  it('does not contain a dependency that carries a no-default-lib directive', () => {
    const name = '/fixture/node_modules/engine/index.d.ts';
    const program = programOf(new Map([[name, `${NO_DEFAULT_LIB}export declare const value: string;`]]));
    const source = sourceOf(program, name);
    expect(program.isSourceFileDefaultLibrary(source)).toBe(true);
    expect(new TypeScriptLibraryFiles(OPTIONS).contains(source)).toBe(false);
  });

  // Oracle: the compiler API declarations sit in the library directory, but
  // they are not library files. Their compiler errors refuse the package.
  it.each(['typescript.d.ts', 'tsserverlibrary.d.ts'])('checks %s in the library directory', (file) => {
    const name = join(LIBRARY_DIRECTORY, file);
    const program = programOf(new Map([[name, BROKEN]]));
    expect(new TypeScriptLibraryFiles(OPTIONS).contains(sourceOf(program, name))).toBe(false);
    expect(mentionsMissing(packageDeclarationDiagnostics(program), name)).toBe(true);
  });

  it('skips the semantic check of a lib file in the library directory', () => {
    const name = join(LIBRARY_DIRECTORY, 'lib.fixture.d.ts');
    const program = programOf(new Map([[name, BROKEN]]));
    expect(new TypeScriptLibraryFiles(OPTIONS).contains(sourceOf(program, name))).toBe(true);
    expect(mentionsMissing(packageDeclarationDiagnostics(program), name)).toBe(false);
  });
});
