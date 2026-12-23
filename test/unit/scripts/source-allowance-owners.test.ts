import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import checkAllowanceOwners from '../../../scripts/source-reachability/checkAllowanceOwners.ts';
import ClosingIssues from '../../../scripts/source-reachability/ClosingIssues.ts';
import GhOwnerIssueStateSource from '../../../scripts/source-reachability/GhOwnerIssueStateSource.ts';
import OwnerIssueState from '../../../scripts/source-reachability/OwnerIssueState.ts';
import OwnerLookupFailure from '../../../scripts/source-reachability/OwnerLookupFailure.ts';
import type OwnerIssueStateSource from '../../../scripts/source-reachability/OwnerIssueStateSource.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Answers from a fixed table and records each lookup, so tests can count API calls. */
class TableSource implements OwnerIssueStateSource {
  readonly asked: number[] = [];
  private readonly table: ReadonlyMap<number, OwnerIssueState | OwnerLookupFailure>;

  constructor(table: ReadonlyMap<number, OwnerIssueState | OwnerLookupFailure>) {
    this.table = table;
  }

  stateOf(issue: number): OwnerIssueState | OwnerLookupFailure {
    this.asked.push(issue);
    return this.table.get(issue) ?? new OwnerLookupFailure(issue, 'no fixture');
  }
}

const OPEN_814 = new OwnerIssueState(814, OwnerIssueState.OPEN);
const OPEN_1052 = new OwnerIssueState(1052, OwnerIssueState.OPEN);
const CLOSED_819 = new OwnerIssueState(819, OwnerIssueState.CLOSED);
const ROWS = [
  '# comment', '#814\tsrc/a.ts', '#819\tsrc/b.ts', '#1052\tsrc/c.ts', '#819\tsrc/d.ts', '#814\tsrc/e.ts', '',
].join('\n');

describe('allowance owner issue states', () => {
  it('reports each row whose owner issue is closed', () => {
    const source = new TableSource(new Map<number, OwnerIssueState | OwnerLookupFailure>([[814, OPEN_814], [819, CLOSED_819], [1052, OPEN_1052]]));
    const report = checkAllowanceOwners(ROWS, source, ClosingIssues.NONE);
    expect(report.violations).toEqual([
      'CLOSED owner #819 for allowance src/b.ts: connect the file, or delete it and its allowance',
      'CLOSED owner #819 for allowance src/d.ts: connect the file, or delete it and its allowance',
    ]);
    // Gate 4j refuses an owner change as a NEW allowance, so no remedy may suggest one.
    expect(report.violations.join('\n')).not.toMatch(/owner change|open owner|move the row/u);
    expect(report.passed).toBe(false);
  });

  it('reports nothing when every owner issue is open, and asks once per distinct issue', () => {
    const source = new TableSource(new Map<number, OwnerIssueState | OwnerLookupFailure>([[814, OPEN_814], [819, new OwnerIssueState(819, OwnerIssueState.OPEN)], [1052, OPEN_1052]]));
    const report = checkAllowanceOwners(ROWS, source, ClosingIssues.NONE);
    expect(report.violations).toEqual([]);
    expect(report.passed).toBe(true);
    expect(source.asked).toEqual([814, 819, 1052]);
  });

  it('treats a failed lookup as a gate failure, never as a pass', () => {
    const source = new TableSource(new Map<number, OwnerIssueState | OwnerLookupFailure>([[814, OPEN_814], [819, new OwnerLookupFailure(819, 'network down')], [1052, OPEN_1052]]));
    const report = checkAllowanceOwners(ROWS, source, ClosingIssues.NONE);
    expect(report.violations).toEqual(['NOT CHECKED owner #819 (2 allowances): network down']);
    expect(report.passed).toBe(false);
  });

  it('refuses malformed rows before any lookup', () => {
    const source = new TableSource(new Map());
    const report = checkAllowanceOwners('src/ownerless.ts\n', source, ClosingIssues.NONE);
    expect(report.violations).toEqual(['MALFORMED allowance: src/ownerless.ts']);
    expect(report.passed).toBe(false);
    expect(source.asked).toEqual([]);
  });

  it('refuses an invalid issue state', () => {
    expect(() => new OwnerIssueState(0, OwnerIssueState.OPEN)).toThrow(RangeError);
    expect(() => new OwnerIssueState(1, 'merged')).toThrow(RangeError);
  });
});

describe('gh owner issue state source', () => {
  function fakeGh(body: string): string {
    const root = mkdtempSync(join(tmpdir(), 'owner-gh-'));
    roots.push(root);
    const path = join(root, 'gh');
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  }

  it.each([['open', OwnerIssueState.OPEN], ['closed', OwnerIssueState.CLOSED]])('reads %s from the issues API', (answer, state) => {
    const command = fakeGh(`test "$1 $2" = "api repos/git-stunts/git-warp/issues/819" || exit 9\necho ${answer}`);
    expect(new GhOwnerIssueStateSource({ command }).stateOf(819)).toEqual(new OwnerIssueState(819, state));
  });

  it('fails a lookup when gh exits non-zero', () => {
    const command = fakeGh('echo "HTTP 403" >&2\nexit 1');
    const result = new GhOwnerIssueStateSource({ command }).stateOf(819);
    expect(result).toEqual(new OwnerLookupFailure(819, 'gh api failed with status 1'));
  });

  it('fails a lookup when gh answers an unknown state', () => {
    const command = fakeGh('echo merged');
    expect(new GhOwnerIssueStateSource({ command }).stateOf(819)).toEqual(new OwnerLookupFailure(819, 'unexpected issue state "merged"'));
  });

  it('makes the command fail, and print no pass, when gh is not available', () => {
    const entry = fileURLToPath(new URL('../../../scripts/source-reachability/check-source-owners.ts', import.meta.url));
    const result = spawnSync(process.execPath, [entry], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 30_000, env: { PATH: join(tmpdir(), 'owner-gh-missing') },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('source-owners: NOT CHECKED owner #814');
    expect(result.stdout).toBe('');
  });

  it('fails a lookup when gh cannot start', () => {
    const command = join(tmpdir(), 'owner-gh-missing', 'gh');
    expect(new GhOwnerIssueStateSource({ command }).stateOf(819)).toEqual(new OwnerLookupFailure(819, 'gh api could not run'));
  });
});
