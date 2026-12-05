import { dirname, resolve } from 'node:path';
import ts from 'typescript';

/**
 * The pre-emit diagnostics of `program`, without the semantic check of
 * TypeScript's own library files: the files in the compiler's library
 * directory. Every other file is checked, including a package or dependency
 * declaration that carries a `no-default-lib` directive, which
 * `skipDefaultLibCheck` would also skip. The packed-artifact smoke checks the
 * public surfaces against the ESNext library and `@types/node`.
 */
export default function packageDeclarationDiagnostics(program: ts.Program): readonly ts.Diagnostic[] {
  const libraryDirectory = resolve(dirname(ts.getDefaultLibFilePath(program.getCompilerOptions())));
  const checked = program.getSourceFiles().filter((file) => resolve(dirname(file.fileName)) !== libraryDirectory);
  return [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...checked.flatMap((file) => program.getSemanticDiagnostics(file)),
    ...program.getGlobalDiagnostics(),
  ];
}
