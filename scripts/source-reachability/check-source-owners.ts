#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import checkAllowanceOwners from './checkAllowanceOwners.ts';
import ClosingIssues from './ClosingIssues.ts';
import closingIssuesSourceFor from './closingIssuesSourceFor.ts';
import GhOwnerIssueStateSource from './GhOwnerIssueStateSource.ts';
import { UNREACHABLE_SOURCE_ALLOWLIST_PATH } from './parseSourceAllowances.ts';

// A lookup failure fails this command: without network access the owners are not checked.
// `--pull-request <N>` or `--merge-group-head <sha>` names the change whose closing issues
// count as closed (#1529); with no arguments, nothing merges.
const closingSource = closingIssuesSourceFor(process.argv.slice(2));
const closing = closingSource === null ? ClosingIssues.NONE : closingSource.closingIssues();
const report = checkAllowanceOwners(readFileSync(resolve(process.cwd(), UNREACHABLE_SOURCE_ALLOWLIST_PATH), 'utf8'), new GhOwnerIssueStateSource(), closing);
if (report.passed) {
  process.stdout.write('source-owners: every allowance names an open owner issue that this change does not close\n');
} else {
  for (const violation of report.violations) process.stderr.write(`source-owners: ${violation}\n`);
  process.exitCode = 1;
}
