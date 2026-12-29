// Test-support verifier. Production code does not read this file today.
// It moved out of src/ under #1517 because its allowance owner #819 closed; the
// tests use it to verify the retained address pages that the cone fold writes.
// #816 S4 (the selection query plane) moves it back to src/ when it connects it (#1527).

import type ConeRecordStorePort from '../../../src/ports/ConeRecordStorePort.ts';
import type ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import type StoredConeBasis from '../../../src/domain/services/cone/StoredConeBasis.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { buildConeRetainedRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import OrdinalGeometry from '../../../src/domain/retained/OrdinalGeometry.ts';
import RetainedGraphManifest from '../../../src/domain/retained/RetainedGraphManifest.ts';

/**
 * Opens retained graph manifests from the cone record store (#815): the live
 * basis under a head, or the bases a lane retains as checkpoints. Opening
 * reads the basis bundle only; no record is read and nothing is copied.
 *
 * A basis marked as holding owned graph reference facts is refused while
 * owned-reference admission is closed (#1352, #1310). Opening it throws the
 * typed admission error, code `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, before
 * the manifest is built, as the checkpoint-tail basis loader does.
 */
export default class RetainedGraphManifestReader {
  readonly #store: ConeRecordStorePort;
  readonly #geometry: OrdinalGeometry;
  readonly #admission: ReferenceAdmissionPolicy;

  /**
   * `geometry` defaults to the one the layout stores; any other fails closed when a manifest opens.
   * `admission` is the owned-reference policy; the production policy when absent.
   */
  constructor(options: {
    readonly store: ConeRecordStorePort;
    readonly geometry?: OrdinalGeometry;
    readonly admission?: ReferenceAdmissionPolicy;
  }) {
    this.#store = options.store;
    this.#geometry = options.geometry ?? OrdinalGeometry.dotPages();
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
  }

  /** The manifest of the basis published under `head`, or null when the clone has none. */
  async open(head: ConeBasisHead): Promise<RetainedGraphManifest | null> {
    const stored = await this.#store.readBasis(head);
    return stored === null ? null : this.#manifestOf(stored, () => `cone basis ${head.ref()}`);
  }

  /** The manifests of the bases `lane` retains, oldest first. */
  async retained(lane: string): Promise<readonly RetainedGraphManifest[]> {
    return (await this.#store.readRetainedBases(lane))
      .map((stored) => this.#manifestOf(stored, () => `retained cone basis ${stored.revision} of ${buildConeRetainedRef(lane)}`));
  }

  /** The manifest of `stored`; `saved` names the basis in a refusal. */
  #manifestOf(stored: StoredConeBasis, saved: () => string): RetainedGraphManifest {
    this.#requireAdmittedMark(stored, saved);
    return new RetainedGraphManifest({ layout: this.#store.recordLayout(), geometry: this.#geometry, basis: stored.basis });
  }

  #requireAdmittedMark(stored: StoredConeBasis, saved: () => string): void {
    if (!stored.basis.ownedReferences.holdsOwnedFacts) {
      return;
    }
    const refusal = this.#admission.markObstruction(saved());
    if (refusal !== null) {
      throw refusal.toError();
    }
  }
}
