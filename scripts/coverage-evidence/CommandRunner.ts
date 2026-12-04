// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';

const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;

/** Runs `command` without a shell and returns its standard output; a failure throws with its standard error. */
export default function runCommand(command: string, args: readonly string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: OUTPUT_LIMIT_BYTES });
  if (result.error !== undefined) throw new Error(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}
