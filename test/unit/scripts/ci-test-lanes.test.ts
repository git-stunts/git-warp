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
});
