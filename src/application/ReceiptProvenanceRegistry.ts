import type ContentStagingAuthority from '../domain/services/ContentStagingAuthority.ts';
import WarpError from '../domain/errors/WarpError.ts';
import type { ApiRuntimeContext, ReceiptProvenance } from '../domain/api/ApiRuntimeContext.ts';
import type ReadReceipt from '../domain/api/ReadReceipt.ts';
import createOpaqueId from '../domain/api/createOpaqueId.ts';
import type CryptoPort from '../ports/CryptoPort.ts';
import type WarpStorage from './WarpStorage.ts';

type ReceiptProvenanceBinding = {
  readonly provenance: ReceiptProvenance;
};

type RecoveryNonceState = {
  readonly nonce: string;
  sequence: number;
};

const RECEIPT_PROVENANCE = new WeakMap<ReadReceipt, ReceiptProvenanceBinding>();
const RECOVERY_NONCES = new WeakMap<WarpStorage, RecoveryNonceState>();

export function createApiRuntimeContext(
  storage: WarpStorage,
  crypto: CryptoPort,
  content?: ContentStagingAuthority,
): ApiRuntimeContext {
  return Object.freeze({
    ...(content === undefined ? {} : { content }),
    createOpaqueId: (namespace, parts) => createOpaqueId(crypto, namespace, parts),
    reserveRecoveryNonce: () => reserveRecoveryNonce(storage),
    bindReceipt: (receipt, provenance) => {
      if (RECEIPT_PROVENANCE.has(receipt)) {
        throw new WarpError('Receipt provenance is already bound', 'E_RECEIPT_PROVENANCE_BOUND');
      }
      RECEIPT_PROVENANCE.set(
        receipt,
        Object.freeze({ provenance: freezeProvenance(provenance) })
      );
    },
  });
}

function reserveRecoveryNonce(storage: WarpStorage): string {
  let state = RECOVERY_NONCES.get(storage);
  if (state === undefined) {
    state = { nonce: globalThis.crypto.randomUUID(), sequence: 0 };
    RECOVERY_NONCES.set(storage, state);
  }
  state.sequence += 1;
  return `${state.nonce}:${state.sequence}`;
}

export function resolveReceiptProvenance(receipt: ReadReceipt): ReceiptProvenance {
  const binding = RECEIPT_PROVENANCE.get(receipt);
  if (binding === undefined) {
    throw new WarpError(
      'Receipt was not issued by a Runtime',
      'E_RECEIPT_PROVENANCE_UNAVAILABLE'
    );
  }
  return binding.provenance;
}

function freezeProvenance(provenance: ReceiptProvenance): ReceiptProvenance {
  return Object.freeze({ ...provenance });
}
