// Test-support verifier. Production code does not read this file today.
// It moved out of src/ under #1517 because its allowance owner #819 closed; the
// tests use it to verify the retained address pages that the cone fold writes.
// #816 S4 (the selection query plane) moves it back to src/ when it connects it (#1527).

import RetainedGraphError from '../../../src/domain/errors/RetainedGraphError.ts';
import type ConeRecordStorePort from '../../../src/ports/ConeRecordStorePort.ts';
import type GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import type ManifestOrdinal from '../../../src/domain/retained/ManifestOrdinal.ts';
import type OrdinalAddress from '../../../src/domain/retained/OrdinalAddress.ts';
import OrdinalAddressPage from '../../../src/domain/retained/OrdinalAddressPage.ts';
import type RetainedGraphManifest from '../../../src/domain/retained/RetainedGraphManifest.ts';

/**
 * Resolves graph-local ordinals to typed record addresses under a retained
 * manifest (#815). Each resolution reads exactly one record, the ordinal's
 * address page, and no sibling page or element record. In the Git store that
 * one record costs the records root, one tree per trie directory on its path
 * and its blob. An ordinal whose writer the manifest does not fold reads
 * nothing and fails closed.
 */
export default class OrdinalAddressResolver {
  readonly #store: ConeRecordStorePort;

  constructor(store: ConeRecordStorePort) {
    this.#store = store;
  }

  /** The address page holding `ordinal` under `manifest`. */
  async openPage(manifest: RetainedGraphManifest, ordinal: GraphOrdinal): Promise<OrdinalAddressPage> {
    manifest.requireFoldedWriter(ordinal);
    const snapshot = await this.#store.readRecords(manifest.basis.root, [OrdinalAddressPage.keyOf(ordinal, manifest.geometry)]);
    const page = snapshot.dotPage(ordinal.kind, ordinal.writerId, manifest.geometry.pageIndexOf(ordinal.counter));
    return new OrdinalAddressPage(manifest.geometry, page);
  }

  async resolve(manifest: RetainedGraphManifest, ordinal: GraphOrdinal): Promise<OrdinalAddress> {
    return (await this.openPage(manifest, ordinal)).resolve(ordinal);
  }

  /** Resolves a pinned ordinal, refusing any manifest other than the one it was pinned to. */
  async resolvePinned(manifest: RetainedGraphManifest, pinned: ManifestOrdinal): Promise<OrdinalAddress> {
    if (!pinned.commitment.equals(manifest.commitment)) {
      throw new RetainedGraphError('Pinned ordinal belongs to another retained manifest', 'E_RETAINED_MANIFEST_MISMATCH', {
        context: { pinned: pinned.commitment.toString(), manifest: manifest.commitment.toString() },
      });
    }
    return await this.resolve(manifest, pinned.ordinal);
  }
}
