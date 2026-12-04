// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type CoverageCommandOutput from './CoverageCommandOutput.ts';

const SUCCESS_EXIT_CODE = 0;
const FAILURE_EXIT_CODE = 1;

/**
 * Runs `action` with a new scratch directory and returns the process exit code: 0 when it
 * completes, 1 when it throws. The error message goes to `errors`. The scratch directory is
 * removed in both cases.
 */
export default async function runWithScratch(
  prefix: string,
  errors: CoverageCommandOutput,
  action: (directory: string) => Promise<void> | void,
): Promise<number> {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  try {
    await action(scratch);
    return SUCCESS_EXIT_CODE;
  } catch (error) {
    errors.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return FAILURE_EXIT_CODE;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
