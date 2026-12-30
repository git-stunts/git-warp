import { join } from 'node:path';
import ts from 'typescript';
import createLibrarySharingProgram from './createLibrarySharingProgram.ts';
import packageDeclarationDiagnostics from './PackageDeclarationDiagnostics.ts';
import PackagePayloadError from './PackagePayloadError.ts';
import PUBLIC_PACKAGE_ENTRYPOINTS from './PublicPackageEntrypoints.ts';

/** The declaration file paths of the supported public exports in a build output. */
export function publicDeclarationRoots(directory: string): string[] {
  return PUBLIC_PACKAGE_ENTRYPOINTS.map((name) => join(directory, `${name}.d.ts`));
}

/**
 * Compiles the declaration closure of the supported public exports, and refuses
 * a closure with compiler errors. Every declaration in the closure is
 * type-checked; TypeScript's own library files are not (see
 * packageDeclarationDiagnostics).
 */
export default function publicDeclarationProgram(directory: string): ts.Program {
  const program = createLibrarySharingProgram(publicDeclarationRoots(directory), {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    skipLibCheck: false,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    strict: true,
  });
  if (packageDeclarationDiagnostics(program).length > 0) {
    throw new PackagePayloadError('public declaration closure has compiler errors; refusing to prune');
  }
  return program;
}
