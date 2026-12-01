/**
 * Operator-facing inspection helpers for the v19 application API.
 *
 * v21 inspects read receipts only (#1251): a receipt that a runtime read issued in this
 * process, with the checkpoint identity it read from. Write and join receipts have no
 * supported inspection.
 */

import { resolveReceiptProvenance } from './src/application/ReceiptProvenanceRegistry.ts';
import ReadReceipt from './src/domain/api/ReadReceipt.ts';
import WarpError from './src/domain/errors/WarpError.ts';
import type ReadIdentity from './src/domain/services/optic/ReadIdentity.ts';

export type ReceiptSubstrateInspection = {
  readonly operation: 'read';
  readonly identity: ReadIdentity | undefined;
};

export type ReceiptInspection = {
  readonly operation: ReadReceipt['operation'];
  readonly outcome: ReadReceipt['outcome'];
  readonly lane: string;
  readonly writer: string;
  readonly reason: string | undefined;
  readonly evidence: 'present' | 'absent';
  readonly objectIds: readonly string[];
  readonly substrate: ReceiptSubstrateInspection;
};

export function inspectReceipt(receipt: ReadReceipt): ReceiptInspection {
  if (!(receipt instanceof ReadReceipt)) {
    throw new WarpError(
      'inspectReceipt inspects read receipts only; write and join receipts have no supported inspection',
      'E_RECEIPT_INSPECTION_UNSUPPORTED'
    );
  }
  const provenance = resolveReceiptProvenance(receipt);
  return Object.freeze({
    operation: receipt.operation,
    outcome: receipt.outcome,
    lane: receipt.timeline,
    writer: receipt.writer,
    reason: receipt.reason,
    evidence: receipt.evidence === undefined ? 'absent' : 'present',
    objectIds: Object.freeze(receiptObjectIds(provenance)),
    substrate: provenance,
  });
}

function receiptObjectIds(provenance: ReceiptSubstrateInspection): string[] {
  if (provenance.identity === undefined) {
    return [];
  }
  return [
    ...new Set([
      provenance.identity.checkpointSha,
      ...provenance.identity.checkpointFrontier.map((entry) => entry.patchSha),
      ...provenance.identity.checkpointIndexShards.map((shard) => shard.oid),
      ...provenance.identity.tailWitnesses.map((witness) => witness.sha),
    ]),
  ];
}
