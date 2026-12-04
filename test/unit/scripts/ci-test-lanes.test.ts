import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import packageJson from '../../../package.json' with { type: 'json' };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const CONVERGENCE = 'test/integration/application/WriterFrontierConvergence.integration.test.ts';
const ATTACHMENT = 'test/integration/api/content-attachment.test.ts';
const CONTRACT = 'test/contract/NeighborProviderPort.contract.test.ts';

describe('CI Node test lanes', () => {
  it('runs every integration file in exactly one lane', () => {
    const shard = packageJson.scripts['test:integration:shard'];

    expect(shard).toContain('vitest run test/integration');
    expect(shard).toContain(`--exclude ${ATTACHMENT}`);
    expect(shard).toContain(`--exclude ${CONVERGENCE}`);
    expect(packageJson.scripts['test:integration:convergence']).toContain(CONVERGENCE);
    expect(packageJson.scripts['test:integration:attachment-bats']).toContain(`${ATTACHMENT} --maxWorkers=1`);
  });

  it('keeps the neighbor-provider contract suite and BATS in pull request CI', () => {
    const lane = packageJson.scripts['test:integration:attachment-bats'];

    expect(lane).toContain(`vitest run ${CONTRACT}`);
    expect(lane).toContain('bats test/bats/');
  });

  it('invokes every lane from the workflow and aggregates them as test-node (22)', () => {
    expect(WORKFLOW).toContain('run: npm run test:integration:shard -- --shard=${{ matrix.shard }}/3');
    expect(WORKFLOW).toContain('run: npm run test:integration:convergence');
    expect(WORKFLOW).toContain('run: npm run test:integration:attachment-bats');
    expect(WORKFLOW).toContain('name: test-node (22)');
    expect(WORKFLOW).toContain('needs: [changes, test-integration, test-convergence, test-attachment-bats, test-docs-units]');
  });

  it('runs the unit suite once, in coverage-threshold', () => {
    expect(WORKFLOW).toContain('run: npm run test:coverage:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:node22:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:local');
  });

  // Oracle: git-stunts/git-warp#1297. Touched-line evidence and the ratchet read the CI
  // report of the exact head, so the job keeps it, also when the threshold fails.
  it('uploads the coverage report of the exact head from coverage-threshold', () => {
    const job = jobSection('coverage-threshold');
    const upload = job.slice(job.indexOf('run: npm run test:coverage:ci'));

    expect(upload).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}\b/u);
    expect(upload).toContain('if: ${{ always() }}');
    expect(upload).toContain('name: coverage-${{ github.event.pull_request.head.sha || github.sha }}');
    expect(upload).toContain('coverage/clover.xml');
    expect(upload).toContain('coverage/coverage-summary.json');
    expect(upload).toContain('if-no-files-found: error');
    expect(upload).toMatch(/retention-days: \d+/u);
  });
});

/** The workflow text of job `name`, up to the next job. */
function jobSection(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = WORKFLOW.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/u.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}
