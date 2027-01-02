import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import createLibrarySharingProgram from '../../../scripts/package-payload/createLibrarySharingProgram.ts';

// Oracle: git-stunts/git-warp#1662. Programs with equal options share TypeScript's own library
// files. Any other file is read again, so an edited declaration is never answered from memory.
const OPTIONS: ts.CompilerOptions = Object.freeze({ noEmit: true, strict: true, types: [], target: ts.ScriptTarget.ESNext });
const LIBRARY_DIRECTORY = dirname(ts.getDefaultLibFilePath(OPTIONS));
const directories: string[] = [];

function declaration(text: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'library-sharing-'));
  directories.push(directory);
  const file = join(directory, 'index.d.ts');
  writeFileSync(file, text);
  return file;
}

function libraryOf(program: ts.Program): readonly ts.SourceFile[] {
  return program.getSourceFiles().filter(({ fileName }) => dirname(fileName) === LIBRARY_DIRECTORY);
}

function messages(program: ts.Program): readonly string[] {
  return ts.getPreEmitDiagnostics(program).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('createLibrarySharingProgram', () => {
  it('shares the library files of programs with equal options, and gives the diagnostics of ts.createProgram', () => {
    const file = declaration('export declare class Leaf extends Error { override message: number; }\n');
    const first = createLibrarySharingProgram([file], OPTIONS);
    const second = createLibrarySharingProgram([file], { ...OPTIONS });

    expect(libraryOf(first).length).toBeGreaterThan(0);
    expect(libraryOf(second).every((source, index) => source === libraryOf(first)[index])).toBe(true);
    expect(messages(first).join('\n')).toContain("Property 'message'");
    expect(messages(second)).toEqual(messages(ts.createProgram([file], OPTIONS)));
  });

  it('reads every other file again', () => {
    const file = declaration('export declare const value: string;\n');
    createLibrarySharingProgram([file], OPTIONS);
    writeFileSync(file, 'export declare const value: Missing;\n');

    expect(messages(createLibrarySharingProgram([file], OPTIONS)).join('\n')).toContain('Missing');
  });

  it('shares nothing between programs with different options', () => {
    const file = declaration('export declare const value: string;\n');
    const strict = libraryOf(createLibrarySharingProgram([file], OPTIONS));
    const loose = libraryOf(createLibrarySharingProgram([file], { ...OPTIONS, strict: false }));

    expect(loose.some((source) => strict.includes(source))).toBe(false);
  });
});
