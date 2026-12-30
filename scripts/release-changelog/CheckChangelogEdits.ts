#!/usr/bin/env node
// usage: CheckChangelogEdits.ts --branch <head-branch> --base <commit> --head <commit>
// Fails when a pull request that is not the release pull request changes CHANGELOG.md.
import process from 'node:process';
import { parseArgs } from 'node:util';

import ProcessCommandRunner from '../coverage-evidence/ProcessCommandRunner.ts';
import { formatFailure } from '../formatFailure.ts';
import ChangelogEditGate from './ChangelogEditGate.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const USAGE = 'usage: CheckChangelogEdits.ts --branch <head-branch> --base <commit> --head <commit>';

function main(argv: readonly string[]): void {
  const { branch, base, head } = parseArgs({
    args: [...argv],
    options: { branch: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' } },
  }).values;
  // An empty commit name would mean HEAD to Git, and the gate would compare a commit with itself.
  if (!branch || !base || !head) { throw new ReleaseChangelogError(USAGE); }
  // Three dots: the change since the merge base, so the changelog of a release on main is not this branch's change.
  const changed = new ProcessCommandRunner().text('git', ['diff', '--name-only', '--no-renames', `${base}...${head}`]);
  const refusal = new ChangelogEditGate(branch).refusal(changed.split('\n'));
  if (refusal !== null) { throw new ReleaseChangelogError(refusal); }
  process.stdout.write('changelog edits: PASS\n');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatFailure(error)}\n`);
  process.exitCode = 1;
}
