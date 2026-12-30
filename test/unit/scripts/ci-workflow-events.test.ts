import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

// Oracle: git-stunts/git-warp#1644. One full CI run for each head: an edit of the title or body
// of a pull request starts only the short workflows that read them, and a run that skipped or
// lost a job never passes a required check.

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.github', 'workflows');
const CI = 'ci.yml';
/** The only workflows that an edit of a pull request starts. Each one ends in about a minute. */
const EDIT_WORKFLOWS = ['pr-issue-reference.yml', 'pull-request-body.yml'];
/** The checks that the ruleset of `main` requires. */
const REQUIRED_CHECKS = ['type-firewall', 'type-firewall-path-hygiene', 'test-node (22)', 'test-bun', 'test-deno', 'coverage-threshold'];
/** GitHub's `pull_request` activity types when a workflow names none; `edited` is not one of them. */
const DEFAULT_TYPES = ['opened', 'synchronize', 'reopened'];

const eventSchema = z.object({ types: z.array(z.string()).optional(), paths: z.array(z.string()).optional() }).nullable();
const workflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  concurrency: z.object({ 'group': z.string(), 'cancel-in-progress': z.union([z.boolean(), z.string()]) }).optional(),
  jobs: z.record(z.string(), z.object({
    name: z.string().optional(),
    if: z.string().optional(),
    needs: z.union([z.string(), z.array(z.string())]).optional(),
    steps: z.array(z.object({ run: z.string().optional() })).default([]),
  })),
});
type Workflow = z.infer<typeof workflowSchema>;

function workflow(name: string): Workflow {
  return workflowSchema.parse(parse(readFileSync(join(WORKFLOWS, name), 'utf8')));
}

/** The activity types of `event`, or null when the workflow does not run on it. */
function typesOf({ on }: Workflow, event: string): readonly string[] | null {
  return event in on ? eventSchema.parse(on[event])?.types ?? DEFAULT_TYPES : null;
}

function pathsOf({ on }: Workflow): readonly string[] {
  return eventSchema.parse(on['pull_request'])?.paths ?? [];
}

const NAMES = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/u.test(name));

describe('workflows that an edit of a pull request starts', () => {
  it('are only the short ones that read the title or body', () => {
    const started = NAMES.filter((name) => ['pull_request', 'pull_request_target', 'pull_request_review']
      .some((event) => typesOf(workflow(name), event)?.includes('edited')));

    expect(started.sort()).toEqual(EDIT_WORKFLOWS);
  });

  it('does not start the full CI, which runs for each new head', () => {
    expect(typesOf(workflow(CI), 'pull_request')).toEqual(['opened', 'synchronize', 'reopened']);
    // A job condition on the event would skip a required job, and GitHub counts that as passed.
    expect(readFileSync(join(WORKFLOWS, CI), 'utf8')).not.toContain('github.event.action');
  });

  it('repeats each gate of the full CI that reads the pull request, and checks the changelog section', () => {
    const commands = (name: string) => Object.values(workflow(name).jobs).flatMap(({ steps }) => steps.map(({ run }) => run ?? '')).join('\n');
    const owners = 'scripts/source-reachability/check-source-owners.ts --pull-request "$PULL_REQUEST"';

    expect(commands(CI)).toContain(owners);
    expect(commands('pull-request-body.yml')).toContain(owners);
    expect(commands('pull-request-body.yml')).toContain('scripts/release-changelog/CheckPullRequestChangelog.ts --event "$GITHUB_EVENT_PATH"');
  });
});

describe('required checks', () => {
  const jobs = Object.entries(workflow(CI).jobs).map(([id, job]) => ({ ...job, check: job.name ?? id }));

  it('are reported by the full CI and by no other workflow', () => {
    expect(jobs.map(({ check }) => check)).toEqual(expect.arrayContaining(REQUIRED_CHECKS));
    for (const name of NAMES.filter((each) => each !== CI)) {
      const checks = Object.entries(workflow(name).jobs).map(([id, job]) => job.name ?? id);
      expect(checks.filter((check) => REQUIRED_CHECKS.includes(check)), name).toEqual([]);
    }
  });

  // A job without a status function is skipped when a job it needs failed, and a skipped job passes.
  it.each(REQUIRED_CHECKS)('%s runs after a failed job that it needs, and is skipped only by a docs-only plan', (check) => {
    const condition = jobs.find((job) => job.check === check)?.if;

    expect([
      undefined, '${{ !cancelled() }}', "${{ !cancelled() && needs.changes.outputs.mode != 'docs' }}",
    ]).toContain(condition);
    if (condition === undefined) expect(workflow(CI).jobs[check]).not.toHaveProperty('needs');
  });
});

describe('workflows that are not required checks', () => {
  it.each(['performance.yml', 'cross-platform-admission.yml'])('%s runs on main, and on a pull request only for its inputs', (name) => {
    const document = workflow(name);

    expect(Object.keys(document.on)).toEqual(expect.arrayContaining(['push', 'workflow_dispatch']));
    expect(pathsOf(document)).toEqual(expect.arrayContaining([`.github/workflows/${name}`, 'package-lock.json']));
  });

  it('runs the platform matrix for each module that its verifier imports', () => {
    const verifier = readFileSync(join(WORKFLOWS, '../../scripts/ci/VerifyCrossPlatformAdmission1132.mjs'), 'utf8');
    const imports = [...verifier.matchAll(/dist\('([^']+)\.js'\)/gu)].map(([, path]) => `${path ?? ''}.ts`);
    const paths = pathsOf(workflow('cross-platform-admission.yml'));

    expect(imports).toContain('src/application/GitStorage.ts');
    expect(imports.filter((path) => !paths.includes(path) && !path.startsWith('src/infrastructure/adapters/'))).toEqual([]);
    expect(paths).toContain('src/infrastructure/adapters/**');
  });

  it('keeps the platform matrix in the merge queue', () => {
    expect(Object.keys(workflow('cross-platform-admission.yml').on)).toContain('merge_group');
  });

  // A release needs a successful Performance run of its exact commit on main.
  it('never cancels the performance run of a push to main', () => {
    expect(workflow('performance.yml').concurrency).toEqual({
      'group': 'performance-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}',
      'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
    });
  });
});
