// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';

import type CommandRunner from './CommandRunner.ts';

const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;

/** Runs commands as child processes without a shell. A failure throws with the command's standard error. */
export default class ProcessCommandRunner implements CommandRunner {
  text(command: string, args: readonly string[]): string {
    return new TextDecoder().decode(this.bytes(command, args));
  }

  bytes(command: string, args: readonly string[]): Uint8Array {
    const result = spawnSync(command, args, { maxBuffer: OUTPUT_LIMIT_BYTES });
    if (result.error !== undefined) throw new Error(`${command} could not start: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr.toString('utf8').trim()}`);
    return result.stdout;
  }
}
