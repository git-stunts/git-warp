import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import ClosingIssues from './ClosingIssues.ts';
import ClosingIssuesLookupFailure from './ClosingIssuesLookupFailure.ts';
import type ClosingIssuesSource from './ClosingIssuesSource.ts';
import { ALLOWANCE_OWNER_REPOSITORY } from './GhOwnerIssueStateSource.ts';
import MergeGroupChange from './MergeGroupChange.ts';
import type PullRequestChange from './PullRequestChange.ts';

const OWNER = ALLOWANCE_OWNER_REPOSITORY.slice(0, ALLOWANCE_OWNER_REPOSITORY.indexOf('/'));
const NAME = ALLOWANCE_OWNER_REPOSITORY.slice(ALLOWANCE_OWNER_REPOSITORY.indexOf('/') + 1);
/** The merge queue that CI checks: `merge_group` runs only for `main`. */
const QUEUE_BRANCH = 'main';
const PAGE_SIZE = 100;
const GH_TIMEOUT_MS = 30_000;
const GH_OUTPUT_BYTES = 4 * 1024 * 1024;
const UNEXPECTED_SHAPE = 'gh api answered an unexpected shape';

const REFERENCES = `closingIssuesReferences(first: ${String(PAGE_SIZE)}) { totalCount nodes { number repository { nameWithOwner } } }`;
const PULL_REQUEST_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${REFERENCES} } } }`;
const MERGE_QUEUE_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) { mergeQueue(branch: $branch) { entries(first: ${String(PAGE_SIZE)}) {
    totalCount nodes { position headCommit { oid } pullRequest { ${REFERENCES} } } } } } }`;

const referencesSchema = z.object({
  totalCount: z.number(),
  nodes: z.array(z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) })),
});
type References = z.infer<typeof referencesSchema>;
const pullRequestSchema = z.object({ data: z.object({ repository: z.object({
  pullRequest: z.object({ closingIssuesReferences: referencesSchema }),
}) }) });
const mergeQueueSchema = z.object({ data: z.object({ repository: z.object({ mergeQueue: z.object({ entries: z.object({
  totalCount: z.number(),
  nodes: z.array(z.object({
    position: z.number(),
    headCommit: z.object({ oid: z.string() }).nullable(),
    pullRequest: z.object({ closingIssuesReferences: referencesSchema }),
  })),
}) }) }) }) });

/**
 * Reads, through `gh api graphql`, the issues of this repository that a pull request or a
 * merge group closes. Every read or shape problem is a failure, never "closes none".
 */
export default class GhClosingIssuesSource implements ClosingIssuesSource {
  private readonly command: string;
  private readonly change: PullRequestChange | MergeGroupChange;

  constructor(options: Readonly<{ command?: string; change: PullRequestChange | MergeGroupChange }>) {
    this.command = options.command ?? 'gh';
    this.change = options.change;
    Object.freeze(this);
  }

  closingIssues(): ClosingIssues | ClosingIssuesLookupFailure {
    return this.change instanceof MergeGroupChange ? this.mergeGroupIssues(this.change) : this.pullRequestIssues(this.change);
  }

  private pullRequestIssues(change: PullRequestChange): ClosingIssues | ClosingIssuesLookupFailure {
    const answer = this.query(pullRequestSchema, PULL_REQUEST_QUERY, ['-F', `number=${String(change.number)}`]);
    if (answer instanceof ClosingIssuesLookupFailure) return answer;
    return closingIssuesOf([answer.data.repository.pullRequest.closingIssuesReferences]);
  }

  private mergeGroupIssues(change: MergeGroupChange): ClosingIssues | ClosingIssuesLookupFailure {
    const answer = this.query(mergeQueueSchema, MERGE_QUEUE_QUERY, ['-f', `branch=${QUEUE_BRANCH}`]);
    if (answer instanceof ClosingIssuesLookupFailure) return answer;
    const { entries } = answer.data.repository.mergeQueue;
    if (entries.totalCount > entries.nodes.length) return new ClosingIssuesLookupFailure('more merge queue entries than one page');
    const head = entries.nodes.find((entry) => entry.headCommit?.oid === change.headSha);
    if (head === undefined) return new ClosingIssuesLookupFailure(`merge group head ${change.headSha} is not in the merge queue`);
    return closingIssuesOf(entries.nodes
      .filter((entry) => entry.position <= head.position)
      .map((entry) => entry.pullRequest.closingIssuesReferences));
  }

  private query<T>(schema: z.ZodType<T>, query: string, variables: readonly string[]): T | ClosingIssuesLookupFailure {
    const result = spawnSync(this.command, [
      'api', 'graphql', '-f', `query=${query}`, '-f', `owner=${OWNER}`, '-f', `name=${NAME}`, ...variables,
    ], { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: GH_OUTPUT_BYTES });
    if (result.error !== undefined) return new ClosingIssuesLookupFailure('gh api could not run');
    if (result.status !== 0) return new ClosingIssuesLookupFailure(`gh api failed with status ${String(result.status)}`);
    try {
      const parsed = schema.safeParse(JSON.parse(result.stdout));
      return parsed.success ? parsed.data : new ClosingIssuesLookupFailure(UNEXPECTED_SHAPE);
    } catch {
      return new ClosingIssuesLookupFailure(UNEXPECTED_SHAPE);
    }
  }
}

function closingIssuesOf(pages: readonly References[]): ClosingIssues | ClosingIssuesLookupFailure {
  if (pages.some((page) => page.totalCount > page.nodes.length)) return new ClosingIssuesLookupFailure('more closing issues than one page');
  return new ClosingIssues(pages.flatMap((page) => page.nodes
    .filter((reference) => reference.repository.nameWithOwner === ALLOWANCE_OWNER_REPOSITORY)
    .map((reference) => reference.number)));
}
