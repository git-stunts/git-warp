import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Oracle: git-stunts/git-warp#1327. The IRONCLAD firewall gates moved from ten jobs into
// shared jobs. The packed consumer now runs in parallel (#1662). Every gate still runs, still fails
// the required `type-firewall` aggregate, and runs even after an earlier gate failed.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const FIREWALL_JOBS = ['type-firewall-static', 'type-firewall-path-hygiene', 'type-firewall-docker', 'type-firewall-packed'];
const STATIC_GATES = [
  'npm run typecheck:src', 'npm run typecheck:test',
  'npm run typecheck:policy', 'npm run typecheck:consumer', 'npm run lint', 'npm run lint:ratchet',
  'npm run lint:sludge', 'npm run lint:semgrep', 'npm run lint:contamination', 'npm run lint:quarantine-graduate',
  'scripts/public-surface/check-history.ts', 'scripts/source-reachability/check-source-history.ts',
  'npm run typecheck:surface', 'npm run lint:md', 'npm run lint:md:code', 'npm run lint:docs-topology',
  'npm run audit:locked', 'scripts/release-changelog/CheckChangelogEdits.ts',
];
const DOCKER_GATES = [
  'npm run check:vocabulary-ir', 'npm run check:capabilities', 'npm run check:sdk-fixture',
  'npm run test:sdk-fixture', 'npm run test:v19-acceptance',
];

/** The workflow text of job `name`, up to the next job. */
function jobSection(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = WORKFLOW.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/u.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}

/** The steps of `job`, each from its `- name:` or `- uses:` line. */
function steps(job: string): string[] {
  return job.split(/\n {6}- /u).slice(1);
}

function stepRunning(job: string, command: string): string {
  const step = steps(job).find((text) => text.split('\n').some((line) => line.trim() === `run: ${command}`
    || line.trim() === command || line.trim().startsWith(`${command} `) || line.trim().endsWith(` ${command}`)));
  expect(step, command).toBeDefined();
  return step ?? '';
}

describe('CI firewall jobs', () => {
  it('runs every static gate as a failing step that runs after an earlier failure', () => {
    const job = jobSection('type-firewall-static');

    for (const command of STATIC_GATES) {
      const step = stepRunning(job, command);
      expect(step, command).not.toContain('continue-on-error');
      expect(step, command).toContain('if: ${{ !cancelled() && steps.');
    }
    expect(job).toContain('fetch-depth: 0');
  });

  // Oracle: review case 1644-1, finding F1. A type error in `scripts/` passed the six required
  // checks, because the compiler step had `continue-on-error`.
  it('hides no failure of any job or step', () => {
    expect(WORKFLOW).not.toMatch(/^ *continue-on-error:/mu);
  });

  it('keeps SDK and v19 gates together with a single cache writer', () => {
    const job = jobSection('type-firewall-docker');

    for (const command of DOCKER_GATES) {
      const step = stepRunning(job, command);
      expect(step, command).not.toContain('continue-on-error');
      expect(step, command).toContain('if: ${{ !cancelled()');
    }
    expect(stepRunning(job, 'npm run test:v19-acceptance'))
      .toContain("GIT_WARP_DOCKER_GHA_CACHE_WRITE: ${{ github.ref == 'refs/heads/main' && '1' || '0' }}");
  });

  // The installed consumer needs its own distribution from this checkout. It must run
  // on the full and docs paths, even if the SDK or v19 gate fails (#1662).
  it('packs the fresh build independently of the SDK and v19 gates', () => {
    const job = jobSection('type-firewall-packed');
    const command = 'bash scripts/smoke-packed-artifact.sh --prepared-artifacts';

    expect(job).not.toMatch(/^ {4}(?:needs|if):/mu);
    expect(job).not.toContain('GIT_WARP_DOCKER_DISTRIBUTION:');
    expect(job).not.toContain('GIT_WARP_DOCKER_GHA_CACHE_WRITE:');
    expect(stepRunning(job, command)).toContain('bash scripts/run-in-docker.sh');
    expect(stepRunning(job, command)).toContain('if: ${{ !cancelled() }}');
    expect(WORKFLOW.split(command)).toHaveLength(2);
  });

  it('makes type-firewall require every firewall job', () => {
    const aggregate = jobSection('type-firewall');

    // `!cancelled()` runs the aggregate after a failed or skipped firewall job, as `always()`
    // did. It differs only for a cancelled run: the aggregate ends at once with the conclusion
    // `cancelled` instead of waiting for a runner to report a failure (CI run 50985421466).
    expect(aggregate).toContain('\n    if: ${{ !cancelled() }}\n');
    for (const name of FIREWALL_JOBS) {
      expect(aggregate).toContain(`      - ${name}\n`);
      expect(aggregate).toContain(`test "\${{ needs['${name}'].result }}" = "success"`);
    }
    expect(WORKFLOW.match(/\n {2}type-firewall-[\w-]+:\n/gu)?.map((line) => line.trim().slice(0, -1)).sort())
      .toEqual([...FIREWALL_JOBS].sort());
  });
});
