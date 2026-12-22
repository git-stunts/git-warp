import type ts from 'typescript';
import TypeScriptLibraryFiles from './TypeScriptLibraryFiles.ts';

/**
 * The pre-emit diagnostics of `program`, without the semantic check of
 * TypeScript's own library files (`TypeScriptLibraryFiles`). Every other file
 * is checked, including a package or dependency declaration that carries a
 * `no-default-lib` directive, which `skipDefaultLibCheck` would also skip, and
 * the compiler API declarations beside the library files. The packed-artifact
 * smoke checks the public surfaces against the ESNext library and `@types/node`.
 */
export default function packageDeclarationDiagnostics(program: ts.Program): readonly ts.Diagnostic[] {
  const library = new TypeScriptLibraryFiles(program.getCompilerOptions());
  const checked = program.getSourceFiles().filter((file) => !library.contains(file));
  return [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...checked.flatMap((file) => program.getSemanticDiagnostics(file)),
    ...program.getGlobalDiagnostics(),
  ];
}
