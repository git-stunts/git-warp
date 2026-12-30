import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import CoverageArtifact from '../../../../scripts/coverage-evidence/CoverageArtifact.ts';
import type CoverageArtifactHost from '../../../../scripts/coverage-evidence/CoverageArtifactHost.ts';
import PullRequestHead from '../../../../scripts/coverage-evidence/PullRequestHead.ts';

export const RUN_ID = 70;
/** The base commit of the double's pull request. */
export const PULL_REQUEST_BASE = 'c'.repeat(40);

/**
 * A `CoverageArtifactHost` with one successful coverage artifact of `head`. Its download
 * writes `files` into the directory, as the extracted artifact would.
 */
export default class ArtifactHostDouble implements CoverageArtifactHost {
  readonly downloads: string[] = [];
  private readonly head: string;
  private readonly files: ReadonlyMap<string, string>;

  constructor(head: string, files: ReadonlyMap<string, string>) {
    this.head = head;
    this.files = files;
  }

  listArtifacts(name: string): readonly CoverageArtifact[] {
    return [new CoverageArtifact({ id: 7, name, runId: RUN_ID, headSha: this.head, expired: false })];
  }

  jobConclusion(): string | null {
    return 'success';
  }

  pullRequestHead(): PullRequestHead {
    return new PullRequestHead({ headSha: this.head, baseSha: PULL_REQUEST_BASE });
  }

  download(artifact: CoverageArtifact, directory: string): void {
    this.downloads.push(directory);
    for (const [name, text] of this.files) writeFileSync(join(directory, name), text);
  }
}
