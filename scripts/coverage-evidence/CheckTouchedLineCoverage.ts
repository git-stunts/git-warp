#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Fails when a change adds or changes a line or branch that the coverage report on disk does
// not cover, and prints the touched-line table (#1644). The coverage-threshold job of
// `.github/workflows/ci.yml` runs it on the report that it merged. To print the table of an
// earlier head from its CI artifact, use `npm run coverage:touched`.
//
//   node scripts/coverage-evidence/CheckTouchedLineCoverage.ts --base <commit-or-branch> --head <commit> --report <coverage-final.json>

import GitCoverageRepository from './GitCoverageRepository.ts';
import ProcessCommandRunner from './ProcessCommandRunner.ts';
import runTouchedLineGate from './TouchedLineGateCommand.ts';

process.exitCode = runTouchedLineGate(process.argv.slice(2), {
  repository: new GitCoverageRepository(new ProcessCommandRunner()),
  output: process.stdout,
  errors: process.stderr,
});
