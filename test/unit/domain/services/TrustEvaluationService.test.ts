import { describe, expect, it } from 'vitest';
import TrustEvaluationService from '../../../../src/domain/services/audit/TrustEvaluationService.ts';
import { SYSTEM_CODES, TRUST_REASON_CODES } from '../../../../src/domain/trust/reasonCodes.ts';
import type { TrustAssessment } from '../../../../src/domain/trust/TrustAssessment.ts';
import type { TrustRecord } from '../../../../src/domain/trust/TrustRecord.ts';
import defaultTrustCrypto from '../../../../src/infrastructure/adapters/TrustCryptoSingleton.ts';
import { MockTrustChainPort } from '../../../helpers/MockTrustChainPort.ts';
import {
  KEY_ADD_1,
  KEY_ADD_2,
  WRITER_BIND_ADD_ALICE,
} from '../trust/fixtures/goldenRecords.ts';

const listWriterIds = async (): Promise<string[]> => ['alice'];

function chainOf(records: TrustRecord[]): MockTrustChainPort {
  const chain = new MockTrustChainPort();
  chain.seed(records);
  return chain;
}

function validChain(): MockTrustChainPort {
  return chainOf([KEY_ADD_1, KEY_ADD_2, WRITER_BIND_ADD_ALICE]);
}

function reasonCodesOf(assessment: TrustAssessment): string[] {
  return assessment.trust.explanations.map((explanation) => explanation.reasonCode);
}

function expectRefusal(assessment: TrustAssessment): void {
  expect(assessment.trustVerdict).toBe('fail');
  expect(assessment.trust.status).toBe('error');
  expect(assessment.trust.explanations.length).toBeGreaterThan(0);
  expect(assessment.trust.explanations.some((explanation) => explanation.trusted)).toBe(false);
}

describe('TrustEvaluationService — missing ports', () => {
  it('accepts the control chain when both ports are configured', async () => {
    const service = new TrustEvaluationService({
      trustChain: validChain(), trustCrypto: defaultTrustCrypto, listWriterIds,
    });

    expect((await service.evaluateTrust('events')).trustVerdict).toBe('pass');
  });

  it('refuses a valid chain with the configuration reason when the trust crypto port is absent', async () => {
    const service = new TrustEvaluationService({ trustChain: validChain(), listWriterIds });

    const assessment = await service.evaluateTrust('events', { mode: 'enforce', writerIds: ['alice'] });

    expectRefusal(assessment);
    expect(reasonCodesOf(assessment)).toEqual(['TRUST_PORT_NOT_CONFIGURED']);
    expect(assessment.trust.explanations[0]?.reason).toBe('Trust crypto port not configured');
  });

  it('refuses with the configuration reason when the trust chain port is absent', async () => {
    const service = new TrustEvaluationService({ trustCrypto: defaultTrustCrypto, listWriterIds });

    const assessment = await service.evaluateTrust('events');

    expectRefusal(assessment);
    expect(reasonCodesOf(assessment)).toEqual(['TRUST_PORT_NOT_CONFIGURED']);
    expect(assessment.trust.explanations[0]?.reason).toBe('Trust chain port not configured');
  });

  it('registers the configuration reason as a system code', () => {
    expect([...SYSTEM_CODES]).toContain('TRUST_PORT_NOT_CONFIGURED');
  });
});

describe('TrustEvaluationService — chain evidence failures', () => {
  it('keeps the invalid-chain reason for a malformed chain', async () => {
    const service = new TrustEvaluationService({
      trustChain: chainOf([WRITER_BIND_ADD_ALICE]), trustCrypto: defaultTrustCrypto, listWriterIds,
    });

    const assessment = await service.evaluateTrust('events');

    expectRefusal(assessment);
    expect(reasonCodesOf(assessment)).toEqual([TRUST_REASON_CODES.TRUST_RECORD_CHAIN_INVALID]);
  });

  it('keeps the invalid-chain reason for a chain that cannot be read', async () => {
    const trustChain = validChain();
    trustChain.failWith(new Error('record bytes are corrupt'));
    const service = new TrustEvaluationService({ trustChain, trustCrypto: defaultTrustCrypto, listWriterIds });

    const assessment = await service.evaluateTrust('events');

    expectRefusal(assessment);
    expect(reasonCodesOf(assessment)).toEqual([TRUST_REASON_CODES.TRUST_RECORD_CHAIN_INVALID]);
    expect(assessment.trust.explanations[0]?.reason).toBe('Trust chain read failed: record bytes are corrupt');
  });
});
