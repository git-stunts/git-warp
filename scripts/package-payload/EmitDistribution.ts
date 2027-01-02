// SPDX-License-Identifier: Apache-2.0
// Emits dist/ in two passes of the TypeScript compiler, which run at the same time:
// JavaScript without comments, and declarations that keep them (#1009). Only the declaration
// pass checks the types, because one check of the same files finds every error; the JavaScript
// is the same with and without a check (#1662). A failed pass fails the build.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

const COMPILER = join('node_modules', 'typescript', 'bin', 'tsc');
const PROJECT = ['-p', 'tsconfig.publish.json'];
const PASSES: readonly (readonly string[])[] = [
  ['--declaration', 'false', '--removeComments', '--noCheck'],
  ['--emitDeclarationOnly'],
];

const statuses = await Promise.all(PASSES.map(async (flags) => {
  const [status] = await once(spawn(process.execPath, [COMPILER, ...PROJECT, ...flags], { stdio: 'inherit' }), 'exit');
  return Number(status ?? 1);
}));
process.exitCode = Math.max(...statuses);
