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

function workflowText(name: string): string {
  return readFileSync(join(WORKFLOWS, name), 'utf8');
}

class AdmissionWorkflow {
  readonly triggers: readonly string[];
  readonly permissions: string;
  readonly runsOn: string;
  readonly operatingSystems: readonly string[];

  constructor(text: string) {
    const document = parseDocument(text);
    if (document.errors.length > 0) throw document.errors[0];
    const on = document.get('on');
    const permissions = document.get('permissions');
    const operatingSystems = document.getIn(['jobs', 'verify', 'strategy', 'matrix', 'os']);
    if (!isMap(on) || !isMap(permissions) || !isSeq(operatingSystems)) {
      throw new TypeError(`${ADMISSION} lost its triggers, permissions or matrix`);
    }
    this.triggers = Object.freeze(on.items.map((pair) => String(pair.key)));
    this.permissions = permissions.items.map((pair) => `${String(pair.key)}=${String(pair.value)}`).join(',');
    this.runsOn = String(document.getIn(['jobs', 'verify', 'runs-on']));
    this.operatingSystems = Object.freeze(operatingSystems.items.map(String));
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

  it('uses the self-hosted runner in no other workflow', () => {
    const others = readdirSync(WORKFLOWS)
      .filter((name) => name.endsWith('.yml') && name !== ADMISSION)
      .filter((name) => /self-hosted|mac-node/u.test(workflowText(name)));
    expect(others).toEqual([]);
  });
});
