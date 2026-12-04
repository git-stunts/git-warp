// SPDX-License-Identifier: Apache-2.0

import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import type CommandRunner from './CommandRunner.ts';
import CoverageArtifact from './CoverageArtifact.ts';
import type CoverageArtifactHost from './CoverageArtifactHost.ts';
import PullRequestHead from './PullRequestHead.ts';

const PAGE_SIZE = 100;
/** The archive name inside the scratch directory; an artifact holds no file with this name. */
const ARCHIVE_FILE = '.coverage-artifact.zip';
const artifactListSchema = z.object({
  artifacts: z.array(z.object({
    id: z.number(),
    name: z.string(),
    expired: z.boolean(),
    workflow_run: z.object({ id: z.number(), head_sha: z.string() }).nullable(),
  })),
});
const jobListSchema = z.object({ jobs: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })) });
const pullRequestSchema = z.object({ headRefOid: z.string(), baseRefName: z.string() });

/** Adapts the `gh` CLI, in the repository of the current directory, to `CoverageArtifactHost`. */
export default class GhCoverageArtifactHost implements CoverageArtifactHost {
  private readonly commands: CommandRunner;

  constructor(commands: CommandRunner) {
    this.commands = commands;
    Object.freeze(this);
  }

  listArtifacts(name: string): readonly CoverageArtifact[] {
    const listed = this.gh(artifactListSchema, ['api', '-X', 'GET', 'repos/{owner}/{repo}/actions/artifacts',
      '-f', `name=${name}`, '-f', `per_page=${PAGE_SIZE}`]);
    // An artifact without a workflow run cannot show which head it measured.
    return listed.artifacts.flatMap(({ id, name: artifactName, expired, workflow_run: run }) => (run === null ? [] : [
      new CoverageArtifact({ id, name: artifactName, runId: run.id, headSha: run.head_sha, expired }),
    ]));
  }

  jobConclusion(runId: number, job: string): string | null {
    // filter=latest: a rerun keeps the run ID and adds an attempt; only the latest attempt counts.
    const listed = this.gh(jobListSchema, ['api', `repos/{owner}/{repo}/actions/runs/${runId}/jobs?filter=latest&per_page=${PAGE_SIZE}`]);
    return listed.jobs.find((entry) => entry.name === job)?.conclusion ?? null;
  }

  pullRequestHead(pullRequest: number): PullRequestHead {
    const head = this.gh(pullRequestSchema, ['pr', 'view', String(pullRequest), '--json', 'headRefOid,baseRefName']);
    return new PullRequestHead({ headSha: head.headRefOid, baseRef: head.baseRefName });
  }

  /**
   * Downloads exactly the artifact with `artifact.id`, the one that the caller verified, and
   * extracts it into `directory`. A download by run and name could pick another upload.
   */
  download(artifact: CoverageArtifact, directory: string): void {
    const archive = join(directory, ARCHIVE_FILE);
    writeFileSync(archive, this.commands.bytes('gh', ['api', `repos/{owner}/{repo}/actions/artifacts/${artifact.id}/zip`]));
    this.commands.text('unzip', ['-q', '-o', archive, '-d', directory]);
    unlinkSync(archive);
  }

  /** Runs a `gh` command that prints JSON and validates the output with `schema`. */
  private gh<T>(schema: z.ZodType<T>, args: readonly string[]): T {
    return schema.parse(JSON.parse(this.commands.text('gh', args)));
  }
}
