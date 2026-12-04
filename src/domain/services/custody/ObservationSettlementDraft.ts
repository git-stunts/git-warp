import type CryptoPort from '../../../ports/CryptoPort.ts';
import type ObservationCustodyCodecPort from '../../../ports/ObservationCustodyCodecPort.ts';
import type CustodyEvidence from './CustodyEvidence.ts';
import type ObservationCustodyIdentity from './ObservationCustodyIdentity.ts';
import { digestOf } from './observationDigestOf.ts';
import ObservationDecodeFailure from './ObservationDecodeFailure.ts';
import type ObservationPublicationEvidence from './ObservationPublicationEvidence.ts';
import type ObservationReceiptCore from './ObservationReceiptCore.ts';
import ObservationRecord from './ObservationRecord.ts';
import ObservationSettlementPage from './ObservationSettlementPage.ts';

/**
 * Largest custody page the custody service writes. Storage accepts more, but a page
 * must also decode again: exceeding the decoder's bound would settle evidence
 * that could never resolve.
 */
export const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/** Why a settlement page could never resolve, so custody can never retain it. */
export type ObservationUnretainableReason = 'evidence-too-large' | 'evidence-undecodable';

/**
 * The exact settlement page that settling one outcome writes, built and judged without writing
 * anything. Settling and checking a recorded reason (#1074 review F-26) build it the same way,
 * so the same preparation evidence and outcome give the same page and the same reason.
 */
export default class ObservationSettlementDraft {
  readonly record: ObservationRecord;
  readonly recordBytes: Uint8Array;
  readonly coreBytes: Uint8Array;
  readonly page: Uint8Array;
  /** Why custody could never retain this page, or null when it could. */
  readonly unretainable: ObservationUnretainableReason | null;

  private constructor(fields: {
    readonly record: ObservationRecord;
    readonly recordBytes: Uint8Array;
    readonly coreBytes: Uint8Array;
    readonly page: Uint8Array;
    readonly unretainable: ObservationUnretainableReason | null;
  }) {
    this.record = fields.record;
    this.recordBytes = fields.recordBytes;
    this.coreBytes = fields.coreBytes;
    this.page = fields.page;
    this.unretainable = fields.unretainable;
    Object.freeze(this);
  }

  /** The page settling `outcome` writes for the attempt `prepared.identity`, whose preparation evidence is `prepared.evidence`. */
  static async of(
    capabilities: { readonly codec: ObservationCustodyCodecPort; readonly crypto: CryptoPort },
    prepared: { readonly identity: ObservationCustodyIdentity; readonly evidence: CustodyEvidence },
    outcome: { readonly core: ObservationReceiptCore; readonly publication: ObservationPublicationEvidence | null },
  ): Promise<ObservationSettlementDraft> {
    const { codec, crypto } = capabilities;
    const coreBytes = codec.encodeCore(outcome.core);
    const record = new ObservationRecord({
      preparation: prepared.identity.binding,
      support: await digestOf(crypto, prepared.evidence.page.record()),
      core: await digestOf(crypto, coreBytes),
      publication: outcome.publication,
    });
    const recordBytes = codec.encodeRecord(record);
    const page = codec.encodeSettlementPage(new ObservationSettlementPage(recordBytes, coreBytes));
    return new ObservationSettlementDraft({ record, recordBytes, coreBytes, page, unretainable: unretainableOf(codec, page, coreBytes) });
  }
}

function unretainableOf(codec: ObservationCustodyCodecPort, page: Uint8Array, coreBytes: Uint8Array): ObservationUnretainableReason | null {
  if (page.length > MAX_PAGE_BYTES) {
    return 'evidence-too-large';
  }
  return codec.decodeCore(coreBytes) instanceof ObservationDecodeFailure ? 'evidence-undecodable' : null;
}
