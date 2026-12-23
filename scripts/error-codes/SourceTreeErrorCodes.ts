import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ErrorCodeCensus from './ErrorCodeCensus.ts';
import ErrorCodePolicy from './ErrorCodePolicy.ts';
import type ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import ErrorCodeSourceScan from './ErrorCodeSourceScan.ts';

/** Where the adoption lists live, relative to the repository root. */
export const PENDING_LIST = 'policy/error-codes-pending.txt';
export const PINNED_LIST = 'policy/error-code-values.txt';
export const RETIREMENT_LIST = 'policy/error-code-retirements.txt';

/** Reads the error codes of every `src/**\/*.ts` file except declarations; paths are repository-relative. */
export function readSourceTreeCensus(root: string): ErrorCodeCensus {
  const source = join(root, 'src');
  const files = sourceFiles(source).sort();
  return new ErrorCodeCensus(files.map((file) => ErrorCodeSourceScan.of(relative(root, file), readFileSync(file, 'utf8'))));
}

/** The checked-in adoption policy, or why it does not parse. */
export function readErrorCodePolicy(root: string): ErrorCodePolicy | ErrorCodePolicyRefusal {
  return ErrorCodePolicy.parse(readFileSync(join(root, PENDING_LIST), 'utf8'), readFileSync(join(root, PINNED_LIST), 'utf8'));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}
