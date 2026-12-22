#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import checkAllowanceOwners from './checkAllowanceOwners.ts';
import GhOwnerIssueStateSource from './GhOwnerIssueStateSource.ts';
import { UNREACHABLE_SOURCE_ALLOWLIST_PATH } from './parseSourceAllowances.ts';

// A lookup failure fails this command: without network access the owners are not checked.
const report = checkAllowanceOwners(readFileSync(resolve(process.cwd(), UNREACHABLE_SOURCE_ALLOWLIST_PATH), 'utf8'), new GhOwnerIssueStateSource());
if (report.passed) {
  process.stdout.write('source-owners: every allowance names an open owner issue\n');
} else {
  for (const violation of report.violations) process.stderr.write(`source-owners: ${violation}\n`);
  process.exitCode = 1;
}
