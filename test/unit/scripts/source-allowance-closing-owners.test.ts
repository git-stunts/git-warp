import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { isMap, isSeq, parseDocument } from 'yaml';
import checkAllowanceOwners from '../../../scripts/source-reachability/checkAllowanceOwners.ts';
import ClosingIssues from '../../../scripts/source-reachability/ClosingIssues.ts';
import ClosingIssuesLookupFailure from '../../../scripts/source-reachability/ClosingIssuesLookupFailure.ts';
import GhClosingIssuesSource from '../../../scripts/source-reachability/GhClosingIssuesSource.ts';
import MergeGroupChange from '../../../scripts/source-reachability/MergeGroupChange.ts';
import OwnerIssueState from '../../../scripts/source-reachability/OwnerIssueState.ts';
import type OwnerIssueStateSource from '../../../scripts/source-reachability/OwnerIssueStateSource.ts';
import PullRequestChange from '../../../scripts/source-reachability/PullRequestChange.ts';
import closingIssuesSourceFor from '../../../scripts/source-reachability/closingIssuesSourceFor.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Every owner issue is open at the time of the run. */
const ALL_OPEN: OwnerIssueStateSource = { stateOf: (issue) => new OwnerIssueState(issue, OwnerIssueState.OPEN) };
const ROWS = ['#814\tsrc/a.ts', '#819\tsrc/b.ts', '#819\tsrc/c.ts', ''].join('\n');
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const REPOSITORY = 'git-stunts/git-warp';

function fakeGh(body: string): string {
  const root = mkdtempSync(join(tmpdir(), 'closing-gh-'));
  roots.push(root);
  const path = join(root, 'gh');
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A fake `gh` that prints `answer` as the GraphQL response. */
function answering(answer: object): string {
  return fakeGh(`test "$1 $2" = "api graphql" || exit 9\ncat <<'JSON'\n${JSON.stringify(answer)}\nJSON`);
}

type References = Readonly<{ totalCount: number; nodes: readonly object[] }>;

function references(...refs: readonly (readonly [string, number])[]): References {
  return { totalCount: refs.length, nodes: refs.map(([nameWithOwner, number]) => ({ number, repository: { nameWithOwner } })) };
}

function queueOf(totalCount: number, entries: readonly (readonly [number, string, References])[]): object {
  return { data: { repository: { mergeQueue: { entries: {
    totalCount,
    nodes: entries.map(([position, oid, closing]) => ({ position, headCommit: { oid }, pullRequest: { closingIssuesReferences: closing } })),
  } } } } };
}

function queue(...entries: readonly (readonly [number, string, References])[]): object {
  return queueOf(entries.length, entries);
}

describe('allowance owners that the change closes (#1529)', () => {
  it('reports each row whose owner issue the change closes, though the owner is still open', () => {
    const report = checkAllowanceOwners(ROWS, ALL_OPEN, new ClosingIssues([819]));
    expect(report.violations).toEqual([
      'CLOSING owner #819 for allowance src/b.ts: this change closes #819; connect the file, or delete it and its allowance',
      'CLOSING owner #819 for allowance src/c.ts: this change closes #819; connect the file, or delete it and its allowance',
    ]);
    expect(report.passed).toBe(false);
  });

  it('passes when the change closes no owner issue', () => {
    expect(checkAllowanceOwners(ROWS, ALL_OPEN, new ClosingIssues([1052])).passed).toBe(true);
    expect(checkAllowanceOwners(ROWS, ALL_OPEN, ClosingIssues.NONE).passed).toBe(true);
  });

  it('fails the gate when the closing issues could not be read', () => {
    const report = checkAllowanceOwners(ROWS, ALL_OPEN, new ClosingIssuesLookupFailure('gh api failed with status 1'));
    expect(report.violations).toEqual(['NOT CHECKED closing issues: gh api failed with status 1']);
    expect(report.passed).toBe(false);
  });

  it('refuses an invalid closing issue number', () => {
    expect(() => new ClosingIssues([0])).toThrow(RangeError);
    expect(() => new ClosingIssues([1.5])).toThrow(RangeError);
  });
});

describe('closing issues of a pull request', () => {
  it('reads the closing issues of this repository only', () => {
    const command = answering({ data: { repository: { pullRequest: {
      closingIssuesReferences: references([REPOSITORY, 819], ['git-stunts/other', 814]),
    } } } });
    const closing = new GhClosingIssuesSource({ command, change: new PullRequestChange(1532) }).closingIssues();
    expect(closing).toEqual(new ClosingIssues([819]));
  });

  it('passes the pull request number to the query', () => {
    const command = fakeGh([
      'case "$*" in *"number=1532"*) ;; *) exit 9 ;; esac',
      `echo '${JSON.stringify({ data: { repository: { pullRequest: { closingIssuesReferences: references() } } } })}'`,
    ].join('\n'));
    expect(new GhClosingIssuesSource({ command, change: new PullRequestChange(1532) }).closingIssues()).toEqual(ClosingIssues.NONE);
  });

  it('fails when gh exits non-zero, cannot start, or answers an unexpected shape', () => {
    const change = new PullRequestChange(1532);
    expect(new GhClosingIssuesSource({ command: fakeGh('exit 1'), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('gh api failed with status 1'));
    expect(new GhClosingIssuesSource({ command: join(tmpdir(), 'closing-gh-missing', 'gh'), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('gh api could not run'));
    expect(new GhClosingIssuesSource({ command: answering({ data: { repository: { pullRequest: null } } }), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('gh api answered an unexpected shape'));
    expect(new GhClosingIssuesSource({ command: fakeGh('echo not-json'), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('gh api answered an unexpected shape'));
  });

  it('fails when the pull request has more closing issues than one page', () => {
    const command = answering({ data: { repository: { pullRequest: {
      closingIssuesReferences: { totalCount: 101, nodes: [{ number: 819, repository: { nameWithOwner: REPOSITORY } }] },
    } } } });
    expect(new GhClosingIssuesSource({ command, change: new PullRequestChange(1532) }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('more closing issues than one page'));
  });

  it('refuses an invalid pull request number', () => {
    expect(() => new PullRequestChange(0)).toThrow(RangeError);
  });
});

describe('closing issues of a merge group', () => {
  it('reads every queue entry up to and including the group head', () => {
    const command = answering(queue(
      [1, OTHER_HEAD, references([REPOSITORY, 814])],
      [2, HEAD, references([REPOSITORY, 819])],
      [3, 'c'.repeat(40), references([REPOSITORY, 1052])],
    ));
    const closing = new GhClosingIssuesSource({ command, change: new MergeGroupChange(HEAD) }).closingIssues();
    expect(closing).toEqual(new ClosingIssues([814, 819]));
  });

  it('fails when the group head is not in the queue', () => {
    const command = answering(queue([1, OTHER_HEAD, references([REPOSITORY, 814])]));
    expect(new GhClosingIssuesSource({ command, change: new MergeGroupChange(HEAD) }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure(`merge group head ${HEAD} is not in the merge queue`));
  });

  it('fails when the queue has no entries page or more entries than one page', () => {
    const change = new MergeGroupChange(HEAD);
    expect(new GhClosingIssuesSource({ command: answering({ data: { repository: { mergeQueue: null } } }), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('gh api answered an unexpected shape'));
    const crowded = queueOf(101, [[1, HEAD, references()]]);
    expect(new GhClosingIssuesSource({ command: answering(crowded), change }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('more merge queue entries than one page'));
  });

  it('fails when an entry has more closing issues than one page', () => {
    const command = answering(queue([1, HEAD, { totalCount: 101, nodes: [] }]));
    expect(new GhClosingIssuesSource({ command, change: new MergeGroupChange(HEAD) }).closingIssues())
      .toEqual(new ClosingIssuesLookupFailure('more closing issues than one page'));
  });

  it('refuses a head that is not a full commit id', () => {
    expect(() => new MergeGroupChange('abc')).toThrow(RangeError);
  });
});

describe('gate 4k in CI', () => {
  const GATE = 'Gate 4k: Dead-source allowances name open owner issues';
  const ci = parseDocument(readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8'));
  const steps = ci.getIn(['jobs', 'type-firewall-static', 'steps']);
  const step = isSeq(steps) ? steps.items.find((item) => isMap(item) && item.get('name') === GATE) : undefined;
  const env = isMap(step) ? step.get('env') : undefined;

  /** Runs the step script with a stub `node` and returns the arguments it got. */
  function gateArguments(event: Readonly<Record<string, string>>): string {
    if (!isMap(step) || !isMap(env)) throw new TypeError(`ci.yml lost the "${GATE}" step or its environment`);
    const bin = mkdtempSync(join(tmpdir(), 'closing-ci-'));
    roots.push(bin);
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nprintf "%s " "$@"\n');
    chmodSync(join(bin, 'node'), 0o755);
    return execFileSync('bash', ['-c', String(step.get('run'))], {
      encoding: 'utf8', env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, ...event },
    }).trim();
  }

  it('reads the event name, pull request number and merge group head', () => {
    expect(isMap(env) ? env.toJSON() : null).toMatchObject({
      EVENT_NAME: '${{ github.event_name }}',
      PULL_REQUEST: '${{ github.event.pull_request.number }}',
      MERGE_GROUP_HEAD: '${{ github.event.merge_group.head_sha }}',
    });
  });

  it.each([
    ['pull_request', '--pull-request 1532'],
    ['merge_group', `--merge-group-head ${HEAD}`],
    ['push', ''],
  ])('passes the closing change on a %s run', (event, expected) => {
    const argumentsOf = gateArguments({ EVENT_NAME: event, PULL_REQUEST: '1532', MERGE_GROUP_HEAD: HEAD });
    expect(argumentsOf).toBe(`--experimental-strip-types scripts/source-reachability/check-source-owners.ts ${expected}`.trim());
  });

  it('gives the job read access to pull requests', () => {
    expect(ci.getIn(['jobs', 'type-firewall-static', 'permissions', 'pull-requests'])).toBe('read');
  });
});

describe('closing issue source for the command line', () => {
  it('selects the change from the arguments', () => {
    expect(closingIssuesSourceFor([])).toBeNull();
    expect(closingIssuesSourceFor(['--pull-request', '1532'])).toEqual(new GhClosingIssuesSource({ change: new PullRequestChange(1532) }));
    expect(closingIssuesSourceFor(['--merge-group-head', HEAD])).toEqual(new GhClosingIssuesSource({ change: new MergeGroupChange(HEAD) }));
  });

  it('makes the command fail when the closing issues cannot be read', () => {
    const entry = fileURLToPath(new URL('../../../scripts/source-reachability/check-source-owners.ts', import.meta.url));
    const result = spawnSync(process.execPath, [entry, '--pull-request', '1532'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 30_000, env: { PATH: join(tmpdir(), 'closing-gh-missing') },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('source-owners: NOT CHECKED closing issues: gh api could not run');
    expect(result.stdout).toBe('');
  });

  it('refuses unknown or incomplete arguments', () => {
    expect(() => closingIssuesSourceFor(['--pull-request'])).toThrow(RangeError);
    expect(() => closingIssuesSourceFor(['--pull-request', 'abc'])).toThrow(RangeError);
    expect(() => closingIssuesSourceFor(['--branch', 'main'])).toThrow(RangeError);
    expect(() => closingIssuesSourceFor(['--pull-request', '1', 'extra'])).toThrow(RangeError);
  });
});
