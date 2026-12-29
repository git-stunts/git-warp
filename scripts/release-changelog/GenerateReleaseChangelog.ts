#!/usr/bin/env node
// usage: GenerateReleaseChangelog.ts --tag vX.Y.Z [--date YYYY-MM-DD]
// Writes the dated section of CHANGELOG.md from the "## Changelog" sections of the merged pull requests.
import process from 'node:process';
import { parseArgs } from 'node:util';

import ProcessCommandRunner from '../coverage-evidence/ProcessCommandRunner.ts';
import { formatFailure } from '../formatFailure.ts';
import GitHubReleaseHistory from './GitHubReleaseHistory.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';
import ReleaseChangelogGenerator from './ReleaseChangelogGenerator.ts';

const USAGE = 'usage: GenerateReleaseChangelog.ts --tag vX.Y.Z [--date YYYY-MM-DD]';

function main(argv: readonly string[]): void {
  const { tag, date } = parseArgs({
    args: [...argv],
    options: { tag: { type: 'string' }, date: { type: 'string' } },
  }).values;
  if (tag === undefined) { throw new ReleaseChangelogError(USAGE); }
  const generator = new ReleaseChangelogGenerator({
    history: new GitHubReleaseHistory(new ProcessCommandRunner()),
    path: 'CHANGELOG.md',
    date: date ?? new Date().toISOString().slice(0, 10),
  });
  process.stdout.write(`${generator.generate(tag)}\n`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatFailure(error)}\n`);
  process.exitCode = 1;
}
