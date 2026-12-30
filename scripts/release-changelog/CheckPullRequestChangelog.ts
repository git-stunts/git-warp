#!/usr/bin/env node
// usage: CheckPullRequestChangelog.ts --event <file>
// Fails when the release generator would refuse the body of the pull request in a GitHub event file.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { formatFailure } from '../formatFailure.ts';
import MergedPullRequest from './MergedPullRequest.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

const USAGE = 'usage: CheckPullRequestChangelog.ts --event <file>';
/** GitHub sends an empty body as null. */
const eventSchema = z.object({ pull_request: z.object({ number: z.number(), body: z.string().nullable() }) });

function main(argv: readonly string[]): void {
  const { event } = parseArgs({ args: [...argv], options: { event: { type: 'string' } } }).values;
  if (!event) { throw new ReleaseChangelogError(USAGE); }
  const { number, body } = eventSchema.parse(JSON.parse(readFileSync(event, 'utf8'))).pull_request;
  // The generator's own reader, so the check and the release give the same answer.
  const changelog = new MergedPullRequest({ number, body: body ?? '' }).changelog();
  process.stdout.write(changelog.present
    ? `changelog section: PASS, entries: ${String(changelog.entries.length)}\n`
    : 'changelog section: PASS, but the body has no "## Changelog" section, so the release changelog will not name this pull request\n');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatFailure(error)}\n`);
  process.exitCode = 1;
}
