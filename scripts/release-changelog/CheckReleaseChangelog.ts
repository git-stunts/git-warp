#!/usr/bin/env node
// usage: CheckReleaseChangelog.ts --tag vX.Y.Z
// Fails when CHANGELOG.md does not account for every pull request that the tag would contain.
import process from 'node:process';
import { parseArgs } from 'node:util';

import ProcessCommandRunner from '../coverage-evidence/ProcessCommandRunner.ts';
import { formatFailure } from '../formatFailure.ts';
import GitHubReleaseHistory from './GitHubReleaseHistory.ts';
import ReleaseChangelogCheck from './ReleaseChangelogCheck.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const USAGE = 'usage: CheckReleaseChangelog.ts --tag vX.Y.Z';

function main(argv: readonly string[]): void {
  const { tag } = parseArgs({ args: [...argv], options: { tag: { type: 'string' } } }).values;
  if (tag === undefined) { throw new ReleaseChangelogError(USAGE); }
  const history = new GitHubReleaseHistory(new ProcessCommandRunner());
  process.stdout.write(`${new ReleaseChangelogCheck({ history, path: 'CHANGELOG.md' }).verify(tag)}\n`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatFailure(error)}\n`);
  process.exitCode = 1;
}
