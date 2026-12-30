import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type ts from 'typescript';
import { listFiles } from './PackedArtifactFiles.ts';
import prunePrivateDeclarations from './PrunePrivateDeclarations.ts';
import publicDeclarationProgram, { publicDeclarationRoots } from './PublicDeclarationProgram.ts';
import ReachableDeclarations from './ReachableDeclarations.ts';
import ReachableDeclarationText from './ReachableDeclarationText.ts';

/**
 * Keeps, inside the public declaration closure, only the declarations that a
 * consumer can reach. The entrypoint files stay as emitted. The closure is then
 * compiled again, so an incorrect removal fails the build, and the files that
 * nothing imports any more are deleted.
 */
export default function pruneUnreachableDeclarations(directory: string): void {
  const program = publicDeclarationProgram(directory);
  const roots = sourceFiles(program, publicDeclarationRoots(directory));
  const files = sourceFiles(program, listFiles(directory, '.d.ts'));
  const reachable = new ReachableDeclarations(program.getTypeChecker(), roots, files);
  for (const file of files.filter((candidate) => !roots.includes(candidate))) {
    writeFileSync(file.fileName, new ReachableDeclarationText(file, reachable).toString());
  }
  prunePrivateDeclarations(directory);
}

function sourceFiles(program: ts.Program, paths: readonly string[]): ts.SourceFile[] {
  const wanted = new Set(paths.map((path) => resolve(path)));
  return program.getSourceFiles().filter((file) => wanted.has(resolve(file.fileName)));
}
