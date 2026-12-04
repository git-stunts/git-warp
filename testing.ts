/**
 * Explicit testing support: the Runtime harness and the Warp composition override.
 *
 * The harness uses a disposable real Git repository so consumer tests exercise
 * the same production composition boundary as `Runtime.open()`.
 */

import { createDefaultRuntimeHarnessHost } from './src/infrastructure/adapters/RuntimeHarnessHostAdapter.ts';
import {
  createRuntimeHarnessWithHost,
  type RuntimeHarness,
  type RuntimeHarnessOptions,
} from './src/testing/RuntimeHarness.ts';

const DEFAULT_RUNTIME_HARNESS_HOST = createDefaultRuntimeHarnessHost();

export async function createRuntimeHarness(
  options: RuntimeHarnessOptions
): Promise<RuntimeHarness> {
  return await createRuntimeHarnessWithHost(options, DEFAULT_RUNTIME_HARNESS_HOST);
}

export { createRuntimeHarnessWithHost };
export type {
  RuntimeHarness,
  RuntimeHarnessHost,
  RuntimeHarnessOptions,
} from './src/testing/RuntimeHarness.ts';
export { overrideWarpComposition } from './src/testing/WarpCompositionOverride.ts';
export type { WarpCompositionOverrideOptions } from './src/application/WarpCompositionOverrides.ts';

/** SPIKE #1344: a selection directory layout with a small bucket capacity reaches deep directories with a few operations. */
export { default as SelectionDirectoryLayout } from './src/domain/retained/SelectionDirectoryLayout.ts';
