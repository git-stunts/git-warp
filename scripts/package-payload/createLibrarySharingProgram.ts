import ts from 'typescript';
import TypeScriptLibraryFiles from './TypeScriptLibraryFiles.ts';

/** TypeScript's own library files, parsed once for each set of compiler options and file name. */
const parsed = new Map<string, ts.SourceFile>();

/**
 * `ts.createProgram`, with TypeScript's own library files shared by all programs of this process
 * that have equal options. A small package names more than 200 library files, so most of the time
 * of its program went to the same parse and bind work (#1662). Every other file is read again for
 * each program. The library files belong to the installed compiler and do not change in a process.
 */
export default function createLibrarySharingProgram(roots: readonly string[], options: ts.CompilerOptions): ts.Program {
  const library = new TypeScriptLibraryFiles(options);
  const host = ts.createCompilerHost(options);
  const settings = JSON.stringify(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, ...settingsOfRead) => {
    const key = `${settings}\0${fileName}`;
    const known = parsed.get(key);
    if (known !== undefined) return known;
    const source = read(fileName, ...settingsOfRead);
    if (source !== undefined && library.contains(source)) parsed.set(key, source);
    return source;
  };
  return ts.createProgram(roots, options, host);
}
