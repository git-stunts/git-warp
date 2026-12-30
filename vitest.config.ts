import './scripts/RequireDockerTests.ts';
import { defineConfig } from 'vitest/config';
import { COVERAGE_EXCLUDE, COVERAGE_INCLUDE } from './scripts/coverage-evidence/CoverageFiles.ts';

export default defineConfig({
  // Externalize the roaring native module from Vite's transform pipeline.
  // roaring contains a .node C++ addon that Vite cannot bundle/transform.
  ssr: {
    external: ['roaring', 'roaring-wasm'],
  },
  test: {
    setupFiles: ['./test/helpers/runtimeHostCommitMessageCodecSetup.ts'],
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)', '**/benchmark/*.benchmark.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'test/runtime/deno/**', '.claude/**'],
    testTimeout: 60000, // 60s timeout for benchmark tests
    server: {
      deps: {
        external: [/\/node_modules\/roaring(-wasm)?\//],
      },
    },
    coverage: {
      provider: 'v8',
      include: [...COVERAGE_INCLUDE],
      exclude: [...COVERAGE_EXCLUDE],
      thresholds: {
        lines: 95.22,
        autoUpdate: false,
      },
    },
  },
});
