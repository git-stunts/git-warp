#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Raises the coverage line ratchet from the CI coverage summary of the checked-out head (#1297).
//
//   npm run coverage:ratchet-from-ci -- --head <full-sha> [--pr <number>]
//
// The checkout must be at <head> with an unchanged vitest.config.ts. The rule is the one of
// `npm run test:coverage`: one reporting step below the measured line coverage, never lower.
// It needs `gh` with access to the repository, and `unzip`.

import { resolve } from 'node:path';

import GhCoverageArtifactHost from './GhCoverageArtifactHost.ts';
import GitCoverageRepository from './GitCoverageRepository.ts';
import ProcessCommandRunner from './ProcessCommandRunner.ts';
import runRaiseRatchetFromCi from './RaiseRatchetFromCiCommand.ts';

const CONFIGURATION_FILE = 'vitest.config.ts';

const commands = new ProcessCommandRunner();
process.exitCode = await runRaiseRatchetFromCi(process.argv.slice(2), {
  host: new GhCoverageArtifactHost(commands),
  repository: new GitCoverageRepository(commands),
  output: process.stdout,
  errors: process.stderr,
}, resolve(CONFIGURATION_FILE));
