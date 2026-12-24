import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { isMap, isSeq, parseDocument } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const ADMISSION = 'cross-platform-admission.yml';
const SELF_HOSTED_LABELS = '["self-hosted","macOS","mac-node"]';

/**
 * The trust rule that decides where a macOS cell runs: trusted events use the
 * self-hosted `mac-node` runner, and every other event falls back to the
 * hosted runner named by `matrix.os`.
 */
const EXPECTED_RUNS_ON = [
  '${{',
  "matrix.os == 'macos-latest'",
  '&& (',
  "github.event_name == 'push'",
  "|| github.event_name == 'merge_group'",
  "|| github.event_name == 'workflow_dispatch'",
  '|| (',
  "github.event_name == 'pull_request'",
  '&& github.event.pull_request.head.repo.full_name == github.repository',
  `&& contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.pull_request.author_association)`,
  ')',
  ')',
  `&& fromJSON('${SELF_HOSTED_LABELS}')`,
  '|| matrix.os',
  '}}',
].join(' ');

/**
 * The npm cache rule: a hosted runner starts with an empty npm cache, so it
 * restores one from the Actions cache. A self-hosted runner keeps its own npm
 * cache between jobs, so it restores and saves nothing.
 */
const EXPECTED_NPM_CACHE = "${{ runner.environment == 'github-hosted' && 'npm' || '' }}";
const EXPECTED_AUTOMATIC_NPM_CACHE = "${{ runner.environment == 'github-hosted' }}";
const SETUP_NODE = 'actions/setup-node@';

function workflowText(name: string): string {
  return readFileSync(join(WORKFLOWS, name), 'utf8');
}

class AdmissionWorkflow {
  readonly triggers: readonly string[];
  readonly permissions: string;
  readonly runsOn: string;
  readonly operatingSystems: readonly string[];
  readonly npmCache: string;
  readonly automaticNpmCache: string;

  constructor(text: string) {
    const document = parseDocument(text);
    if (document.errors.length > 0) throw document.errors[0];
    const on = document.get('on');
    const permissions = document.get('permissions');
    const operatingSystems = document.getIn(['jobs', 'verify', 'strategy', 'matrix', 'os']);
    const steps = document.getIn(['jobs', 'verify', 'steps']);
    if (!isMap(on) || !isMap(permissions) || !isSeq(operatingSystems) || !isSeq(steps)) {
      throw new TypeError(`${ADMISSION} lost its triggers, permissions, matrix or steps`);
    }
    const nodeSetups = steps.items.filter((step) => isMap(step) && String(step.get('uses')).startsWith(SETUP_NODE));
    const [nodeSetup] = nodeSetups;
    if (nodeSetups.length !== 1 || !isMap(nodeSetup)) {
      throw new TypeError(`${ADMISSION} must set up Node.js in exactly one step`);
    }
    this.triggers = Object.freeze(on.items.map((pair) => String(pair.key)));
    this.permissions = permissions.items.map((pair) => `${String(pair.key)}=${String(pair.value)}`).join(',');
    this.runsOn = String(document.getIn(['jobs', 'verify', 'runs-on']));
    this.operatingSystems = Object.freeze(operatingSystems.items.map(String));
    this.npmCache = String(nodeSetup.getIn(['with', 'cache']));
    this.automaticNpmCache = String(nodeSetup.getIn(['with', 'package-manager-cache']));
    Object.freeze(this);
  }
}

describe('macOS admission runner policy', () => {
  const workflow = new AdmissionWorkflow(workflowText(ADMISSION));

  it('routes only trusted macOS cells to mac-node and falls back to the matrix runner', () => {
    expect(workflow.runsOn).toBe(EXPECTED_RUNS_ON);
    expect(workflow.operatingSystems).toEqual(['ubuntu-latest', 'macos-latest', 'windows-latest']);
  });

  it('never trusts a fork: the pull request rule needs a same-repository head', () => {
    expect(workflow.runsOn).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(workflow.runsOn).not.toContain('pull_request_target');
  });

  it('keeps a read-only token and no pull_request_target trigger', () => {
    expect(workflow.permissions).toBe('contents=read');
    expect(workflow.triggers).toEqual(['pull_request', 'push', 'merge_group', 'workflow_dispatch']);
  });

  it('explains the policy in the header comment', () => {
    const header = workflowText(ADMISSION).split('\nname:')[0];
    expect(header).toContain('Runner policy for the macOS cells.');
    expect(header).toContain('never a fork');
    expect(header).toContain('OWNER, MEMBER or COLLABORATOR');
  });

  // Oracle: git-stunts/git-warp#1530 follow-up, measured 2026-12-22. `setup-node` archives the
  // npm cache directory of the runner user. On the self-hosted runner that directory is the
  // host's own npm cache: the archive was 2,425,969,862 bytes, a restore took 112 to 211 s and a
  // save 188 to 244 s, in cells whose work takes about 25 s. `package.json` names npm in
  // `packageManager`, so `setup-node` also caches when `cache` is empty unless
  // `package-manager-cache` is false. Both inputs must follow the runner.
  it('restores and saves the npm cache on hosted runners only', () => {
    expect(workflow.npmCache).toBe(EXPECTED_NPM_CACHE);
    expect(workflow.automaticNpmCache).toBe(EXPECTED_AUTOMATIC_NPM_CACHE);
  });

  it('explains the npm cache rule in the header comment', () => {
    const header = workflowText(ADMISSION).split('\nname:')[0];
    expect(header).toContain('npm cache');
    expect(header).toContain('runner.environment');
  });

  it('uses the self-hosted runner in no other workflow', () => {
    const others = readdirSync(WORKFLOWS)
      .filter((name) => name.endsWith('.yml') && name !== ADMISSION)
      .filter((name) => /self-hosted|mac-node/u.test(workflowText(name)));
    expect(others).toEqual([]);
  });
});
