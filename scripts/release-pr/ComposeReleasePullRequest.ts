#!/usr/bin/env node
// usage: ComposeReleasePullRequest.ts --tag vX.Y.Z --goalpost <issue-number>
// Generates the release changelog, then writes the release-prep PR body to stdout. It refuses to write one
// without the goalpost issue number, or while the generated CHANGELOG.md is not committed.
import process from 'node:process';
import { parseArgs } from 'node:util';

import GitCoverageRepository from '../coverage-evidence/GitCoverageRepository.ts';
import ProcessCommandRunner from '../coverage-evidence/ProcessCommandRunner.ts';
import { formatFailure } from '../formatFailure.ts';
import GitHubReleaseHistory from '../release-changelog/GitHubReleaseHistory.ts';
import ReleaseChangelogGenerator from '../release-changelog/ReleaseChangelogGenerator.ts';
import ReleaseGoalpost from './ReleaseGoalpost.ts';
import ReleasePullRequest from './ReleasePullRequest.ts';
import ReleasePullRequestCommand from './ReleasePullRequestCommand.ts';
import ReleasePullRequestError from './ReleasePullRequestError.ts';

const USAGE = 'usage: ComposeReleasePullRequest.ts --tag vX.Y.Z --goalpost <issue-number>';

function main(argv: readonly string[]): void {
  const { tag, goalpost } = parseArgs({
    args: [...argv],
    options: { tag: { type: 'string' }, goalpost: { type: 'string' } },
  }).values;
  if (tag === undefined || goalpost === undefined) {
    throw new ReleasePullRequestError(USAGE);
  }
  const pullRequest = new ReleasePullRequest({ tag, goalpost: new ReleaseGoalpost(goalpost) });
  const commands = new ProcessCommandRunner();
  const command = new ReleasePullRequestCommand({
    changelog: new ReleaseChangelogGenerator({
      history: new GitHubReleaseHistory(commands),
      path: 'CHANGELOG.md',
      date: new Date().toISOString().slice(0, 10),
    }),
    workingTree: new GitCoverageRepository(commands),
  });
  process.stdout.write(command.body(pullRequest));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatFailure(error)}\n`);
  process.exitCode = 1;
}
