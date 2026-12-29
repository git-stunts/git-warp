import { describe, it, expect, vi } from 'vitest';
import type { IntentAdmissionReceipt } from '../../../src/domain/admission/IntentAdmissionReceipt.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import type { WarpIntentDescriptor } from '../../../src/domain/types/WarpIntentDescriptor.ts';
import WarpWorldline from '../../../src/domain/WarpWorldline.ts';
import ProjectionHandle from '../../../src/domain/services/ProjectionHandle.ts';
import WasmVerifiedAdmissionService from '../../../src/domain/services/admission/WasmVerifiedAdmissionService.ts';
import {
  testDerivedIntentAdmissionReceipt,
  testObstructedIntentAdmissionReceipt,
} from '../../helpers/intentAdmission.ts';

const TRUSTED_WASM_DIGEST = 'sha256:synthetic-trusted-lowerer';
const OTHER_WASM_DIGEST = 'sha256:synthetic-other-lowerer';

type AdmitIntent = (descriptor: WarpIntentDescriptor) => Promise<IntentAdmissionReceipt>;

function createStubWorldline(admitIntent: AdmitIntent): WarpWorldline {
  return new WarpWorldline({
    worldlineName: 'events',
    writerId: 'agent-1',
    commitPatch: async () => 'patch-sha',
    createWorldline: () => new ProjectionHandle({
      graph: {
        observer: async () => {
          throw new Error('unused observer path');
        },
      },
    }),
    admitIntent,
  });
}

function createService(
  admitIntent: AdmitIntent,
  trustedWasmDigest = TRUSTED_WASM_DIGEST,
): WasmVerifiedAdmissionService {
  return new WasmVerifiedAdmissionService({
    worldline: createStubWorldline(admitIntent),
    readAdmissionBasis: async () => 'frontier:intent-journal:test',
    verifierPolicy: { trustedWasmDigest },
  });
}

describe('WasmVerifiedAdmissionPort & WasmVerifiedAdmissionService', () => {
  const validIntentDescriptor: WarpIntentDescriptor = {
    intentId: 'intent:xyph:quest:claim:001',
    nutritionLabel: {
      bundleHash: 'sha256:bundle123',
      coreHash: 'sha256:core123',
      profile: 'continuum.lane.lawful-autonomous/v1',
      budget: '50',
    },
    precommitGuards: [
      {
        op: 'nodeStatus',
        nodeId: 'quest:abc',
        expected: 'READY',
        failureTag: 'QuestNotReady',
      },
    ],
    suffixTransform: {
      op: 'claimQuest',
      payload: { questId: 'quest:abc' },
    },
  };

  const trustedReport = {
    reportDigest: 'sha256:validReportDigest',
    wasmDigest: TRUSTED_WASM_DIGEST,
    verified: true,
  };

  const invalidReport = {
    reportDigest: 'sha256:invalidReportDigest',
    wasmDigest: 'sha256:unknownWasmDigest',
    verified: false,
  };

  function derivedAdmission() {
    return vi.fn<AdmitIntent>(async (descriptor) =>
      testDerivedIntentAdmissionReceipt(descriptor.intentId, 'blob:intent:sha123'));
  }

  it('admits through the worldline when the configured policy trusts the report', async () => {
    const admitIntent = derivedAdmission();
    const service = createService(admitIntent);

    const outcome = await service.admitWasmIntent(validIntentDescriptor, trustedReport);

    expect(outcome.outcome.kind).toBe('derived');
    expect(outcome).toMatchObject({
      intentId: 'intent:xyph:quest:claim:001',
      publicationRef: 'blob:intent:sha123',
    });
    expect(admitIntent.mock.calls).toEqual([[validIntentDescriptor]]);
  });

  it('should reject admission if verifier report is invalid or untrusted', async () => {
    const service = createService(derivedAdmission());
    const outcome = await service.admitWasmIntent(validIntentDescriptor, invalidReport);
    const admission = outcome.outcome;

    expect(admission.kind).toBe('obstruction');
    if (admission.kind !== 'obstruction') {
      throw new Error('expected obstruction admission');
    }
    expect(admission.witness.reason).toMatchObject({
      family: 'invalid-derivation',
      code: 'git-warp.untrusted-wasm-verifier-report',
    });
    expect(admission.witness.evaluation.evaluationCoordinateRef).toBe(
      'frontier:intent-journal:test'
    );
    expect(admission.witness.suppliedEvidenceRefs).toContain(
      'warp:wasm-module:sha256%3AunknownWasmDigest'
    );
    expect(admission.witness.suppliedEvidenceRefs).toContain(
      'warp:wasm-report-status:unverified'
    );
  });

  it.each([
    ['an unverified report and an unknown module', invalidReport],
    ['an unverified report for the trusted module', { ...trustedReport, verified: false }],
    ['a verified report for an untrusted module', { ...trustedReport, wasmDigest: OTHER_WASM_DIGEST }],
  ])('refuses %s without calling worldline admission', async (_label, report) => {
    const admitIntent = derivedAdmission();
    const service = createService(admitIntent);

    const outcome = await service.admitWasmIntent(validIntentDescriptor, report);

    expect(outcome.outcome.kind).toBe('obstruction');
    expect(admitIntent).not.toHaveBeenCalled();
  });

  it('evaluates the same report under each isolated configured policy', async () => {
    const report = { ...trustedReport, wasmDigest: OTHER_WASM_DIGEST };
    const refusingAdmission = derivedAdmission();
    const trustingAdmission = derivedAdmission();
    const refusing = createService(refusingAdmission, TRUSTED_WASM_DIGEST);
    const trusting = createService(trustingAdmission, OTHER_WASM_DIGEST);

    const refused = await refusing.admitWasmIntent(validIntentDescriptor, report);
    const admitted = await trusting.admitWasmIntent(validIntentDescriptor, report);

    expect(refused.outcome).toMatchObject({
      kind: 'obstruction',
      witness: {
        requiredEvidenceRefs: [
          `warp:wasm-module:${encodeURIComponent(TRUSTED_WASM_DIGEST)}`,
          'warp:wasm-report:verified',
        ],
      },
    });
    expect(refusingAdmission).not.toHaveBeenCalled();
    expect(admitted.outcome.kind).toBe('derived');
    expect(trustingAdmission).toHaveBeenCalledTimes(1);
  });

  it('does not compose without a verifier policy', () => {
    expect(() => {
      // @ts-expect-error The policy is required: the service has no built-in trust anchor.
      const service = new WasmVerifiedAdmissionService({
        worldline: createStubWorldline(derivedAdmission()),
        readAdmissionBasis: async () => 'frontier:intent-journal:test',
      });
      return service;
    }).toThrow();
  });

  it.each(['', '   '])('refuses composition with the blank trusted digest %j', (digest) => {
    expect(() => createService(derivedAdmission(), digest)).toThrow(
      expect.objectContaining({ constructor: WarpError, code: 'E_VALIDATION' }),
    );
  });

  it('should reflect precommit guard obstructions encountered during worldline admission', async () => {
    const service = createService(async (descriptor) =>
      testObstructedIntentAdmissionReceipt(descriptor.intentId, 'git-warp.quest-not-ready'));
    const outcome = await service.admitWasmIntent(validIntentDescriptor, trustedReport);
    const admission = outcome.outcome;

    expect(admission.kind).toBe('obstruction');
    if (admission.kind !== 'obstruction') {
      throw new Error('expected obstruction admission');
    }
    expect(admission.witness.reason.code).toBe('git-warp.quest-not-ready');
  });
});
