import type ContentStagingAuthority from '../services/ContentStagingAuthority.ts';
import type ReadIdentity from '../services/optic/ReadIdentity.ts';
import type { CreateOpaqueId } from './createOpaqueId.ts';
import type ReadReceipt from './ReadReceipt.ts';

/** What `/diagnostics` reads back about a read receipt: the checkpoint identity it read from (#1251). */
export type ReceiptProvenance = {
  readonly operation: 'read';
  readonly identity: ReadIdentity | undefined;
};

export type ApiRuntimeContext = {
  readonly content?: ContentStagingAuthority;
  readonly createOpaqueId: CreateOpaqueId;
  readonly reserveRecoveryNonce: () => string;
  readonly bindReceipt: (receipt: ReadReceipt, provenance: ReceiptProvenance) => void;
};
