/**
 * WasmVerifiedAdmissionService — implementation of WasmVerifiedAdmissionPort.
 */

import WasmVerifiedAdmissionPort, { type WasmVerifierReport } from '../../../ports/WasmVerifiedAdmissionPort.ts';
import AdmissionObstructionReason from '../../admission/AdmissionObstructionReason.ts';
import AdmissionRetryDisposition from '../../admission/AdmissionRetryDisposition.ts';
import type { IntentAdmissionReceipt } from '../../admission/IntentAdmissionReceipt.ts';
import WarpError from '../../errors/WarpError.ts';
import type { WarpIntentDescriptor } from '../../types/WarpIntentDescriptor.ts';
import type WarpWorldline from '../../WarpWorldline.ts';
import { createObstructedIntentAdmissionReceipt } from './IntentAdmissionReceiptFactory.ts';

/** The composition boundary supplies this policy; the service has no built-in trust anchor. */
export type WasmVerifierPolicy = {
  readonly trustedWasmDigest: string;
};

export type WasmVerifiedAdmissionServiceOptions = {
  readonly worldline: WarpWorldline;
  readonly readAdmissionBasis: () => Promise<string>;
  readonly verifierPolicy: WasmVerifierPolicy;
};

export default class WasmVerifiedAdmissionService extends WasmVerifiedAdmissionPort {
  private readonly _worldline: WarpWorldline;
  private readonly _readAdmissionBasis: () => Promise<string>;
  private readonly _trustedWasmDigest: string;

  constructor(options: WasmVerifiedAdmissionServiceOptions) {
    super();
    this._worldline = options.worldline;
    this._readAdmissionBasis = options.readAdmissionBasis;
    this._trustedWasmDigest = requireTrustedWasmDigest(options.verifierPolicy);
  }

  async admitWasmIntent(
    descriptor: WarpIntentDescriptor,
    report: WasmVerifierReport,
  ): Promise<IntentAdmissionReceipt> {
    if (!report.verified || report.wasmDigest !== this._trustedWasmDigest) {
      return await this._untrustedReportReceipt(descriptor, report);
    }

    return await this._worldline.admitIntent(descriptor);
  }

  private async _untrustedReportReceipt(
    descriptor: WarpIntentDescriptor,
    report: WasmVerifierReport,
  ): Promise<IntentAdmissionReceipt> {
    const destinationBasisRef = await this._readAdmissionBasis();
    return createObstructedIntentAdmissionReceipt({
      descriptor,
      graphName: this._worldline.worldlineName,
      writerId: this._worldline.writerId,
      channel: 'admitted',
      ownerId: this._worldline.writerId,
    }, {
      destinationBasisRef,
      evaluationCoordinateRef: destinationBasisRef,
      reason: AdmissionObstructionReason.invalidDerivation(
        'git-warp.untrusted-wasm-verifier-report'
      ),
      suppliedEvidenceRefs: wasmReportEvidenceRefs(report),
      requiredEvidenceRefs: trustedWasmEvidenceRefs(this._trustedWasmDigest),
      failedConditionRef: 'warp:condition:trusted-wasm-verifier-report',
      retry: AdmissionRetryDisposition.withEvidence(),
    });
  }
}

function requireTrustedWasmDigest(policy: WasmVerifierPolicy): string {
  if (policy.trustedWasmDigest.trim().length === 0) {
    throw new WarpError('WasmVerifierPolicy trustedWasmDigest is required', 'E_VALIDATION');
  }
  return policy.trustedWasmDigest;
}

function wasmReportEvidenceRefs(report: WasmVerifierReport): readonly string[] {
  return [
    `warp:wasm-report:${encodeURIComponent(report.reportDigest)}`,
    `warp:wasm-report-status:${report.verified ? 'verified' : 'unverified'}`,
    `warp:wasm-module:${encodeURIComponent(report.wasmDigest)}`,
  ];
}

function trustedWasmEvidenceRefs(trustedDigest: string): readonly string[] {
  return [
    'warp:wasm-report:verified',
    `warp:wasm-module:${encodeURIComponent(trustedDigest)}`,
  ];
}
