#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Raises the coverage line ratchet from the CI coverage summary of the checked-out head (#1297).
//
//   npm run coverage:ratchet-from-ci -- --head <full-sha> [--pr <number>]
//
// The checkout must be at <head> with an unchanged vitest.config.ts. The rule is the one of
// `npm run test:coverage`: one reporting step below the measured line coverage, never lower.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import raiseLineRatchetFromCi from './CiLineRatchet.ts';
import CoverageArtifactRefusal from './CoverageArtifactRefusal.ts';
import parseCoverageEvidenceArguments from './CoverageEvidenceArguments.ts';
import fetchCoverageArtifact from './FetchCoverageArtifact.ts';
import GhCoverageArtifactHost from './GhCoverageArtifactHost.ts';
import GitCoverageRepository from './GitCoverageRepository.ts';

const USAGE = 'usage: npm run coverage:ratchet-from-ci -- --head <full-sha> [--pr <number>]';
const CONFIGURATION_FILE = 'vitest.config.ts';

async function raiseRatchet(directory: string): Promise<void> {
  const request = parseCoverageEvidenceArguments(process.argv.slice(2), USAGE);
  const repository = new GitCoverageRepository();
  if (repository.changesAgainstHead(CONFIGURATION_FILE)) {
    throw new Error(`coverage-ratchet: ${CONFIGURATION_FILE} has local changes; commit or set them aside first`);
  }
  const download = fetchCoverageArtifact(new GhCoverageArtifactHost(), request, directory);
  if (download instanceof CoverageArtifactRefusal) throw new Error(`coverage-ratchet: ${download.reason}`);
  const result = await raiseLineRatchetFromCi(download, {
    checkoutHead: repository.currentHead(), configurationPath: resolve(CONFIGURATION_FILE),
  });
  if (result instanceof CoverageArtifactRefusal) throw new Error(`coverage-ratchet: ${result.reason}`);
  process.stdout.write(result === null
    ? `coverage-ratchet: the threshold already meets the CI measurement of ${request.head}; unchanged\n`
    : `coverage-ratchet: line ratchet raised from CI-measured ${result}% less one reporting step (run ${download.artifact.runId})\n`);
}

const scratch = mkdtempSync(join(tmpdir(), 'coverage-ratchet-from-ci-'));
try {
  await raiseRatchet(scratch);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
