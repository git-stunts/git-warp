import type ContentStagingAuthority from '../services/ContentStagingAuthority.ts';
import type ReadIdentity from '../services/optic/ReadIdentity.ts';
import type ReadReceipt from './ReadReceipt.ts';

/** What `/diagnostics` reads back about a read receipt: the checkpoint identity it read from (#1251). */
export type ReceiptProvenance = {
  readonly operation: 'read';
  readonly identity: ReadIdentity | undefined;
};

export type OpaqueIdNamespace = 'tick' | 'evidence' | 'admission';
export type OpaqueIdPart = string | number;

export type ApiRuntimeContext = {
  readonly content?: ContentStagingAuthority;
  readonly createOpaqueId: (
    namespace: OpaqueIdNamespace,
    parts: readonly OpaqueIdPart[]
  ) => Promise<string>;
  readonly reserveRecoveryNonce: () => string;
  readonly bindReceipt: (receipt: ReadReceipt, provenance: ReceiptProvenance) => void;
};
