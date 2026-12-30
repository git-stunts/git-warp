import { unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { listFiles } from './PackedArtifactFiles.ts';
import publicDeclarationProgram from './PublicDeclarationProgram.ts';

/** Keeps exactly the declaration closure required by the supported public exports. */
export default function prunePrivateDeclarations(directory: string): void {
  const program = publicDeclarationProgram(directory);
  const required = new Set(program.getSourceFiles().map((file) => resolve(file.fileName)));
  for (const path of listFiles(directory, '.d.ts')) {
    if (!required.has(resolve(path))) {
      unlinkSync(path);
    }
  }
}
