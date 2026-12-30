#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Prints the touched-line coverage table of one head from its CI coverage artifact (#1297).
//
//   npm run coverage:touched -- --head <full-sha> [--pr <number>]
//
// It reads `coverage-<head>` from the coverage-threshold job of `.github/workflows/ci.yml`,
// maps `git diff -U0 $(git merge-base <base> <head>) <head>` onto its coverage-final.json, and
// refuses when no report of exactly that head exists. `<base>` is the base commit of the pull
// request with --pr, and otherwise the local origin/main. Fetch the head and the base first.
// It needs `gh` with access to the repository, and `unzip`.

import GhCoverageArtifactHost from './GhCoverageArtifactHost.ts';
import GitCoverageRepository from './GitCoverageRepository.ts';
import ProcessCommandRunner from './ProcessCommandRunner.ts';
import runTouchedLineCoverage from './TouchedLineCoverageCommand.ts';

const commands = new ProcessCommandRunner();
process.exitCode = await runTouchedLineCoverage(process.argv.slice(2), {
  host: new GhCoverageArtifactHost(commands),
  repository: new GitCoverageRepository(commands),
  output: process.stdout,
  errors: process.stderr,
});
