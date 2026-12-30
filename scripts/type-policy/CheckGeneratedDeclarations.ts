#!/usr/bin/env node

/**
 * Refuses an explicit `any` in the declarations that the package publishes.
 *
 * `npm run typecheck:surface` runs this after the build, because the build generates
 * those declarations. ESLint sees only the source, so a type that the compiler infers
 * as `any` first shows here. An argument names another directory than `dist`.
 */

import { readFileSync } from 'node:fs';
import { listFiles } from '../package-payload/PackedArtifactFiles.ts';
import { findDeclarationAnyViolations } from './DeclarationAnyScanner.ts';

const directory = process.argv[2] ?? 'dist';
const files = listFiles(directory, '.d.ts');
const violations = files.flatMap((file) => findDeclarationAnyViolations(readFileSync(file, 'utf8'), file));

if (files.length === 0) {
  console.error(`generated declarations: ${directory} holds no declaration file; build the package first`);
  process.exitCode = 1;
} else if (violations.length > 0) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`generated declarations: no explicit any in ${files.length} file(s)`);
}
