// SPDX-License-Identifier: Apache-2.0

/**
 * Runs host commands for the coverage evidence adapters. `ProcessCommandRunner` runs them as
 * child processes; tests inject a fake to check the exact command lines.
 */
export default interface CommandRunner {
  /** Runs `command` without a shell and returns its standard output as UTF-8 text; a failure throws. */
  text(command: string, args: readonly string[]): string;
  /** Runs `command` without a shell and returns its standard output as bytes; a failure throws. */
  bytes(command: string, args: readonly string[]): Uint8Array;
}
