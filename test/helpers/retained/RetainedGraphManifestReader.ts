// Test-support verifier. Production code does not read this file today.
// It moved out of src/ under #1517 because its allowance owner #819 closed; the
// tests use it to verify the retained address pages that the cone fold writes.
// #816 S4 (the selection query plane) moves it back to src/ when it connects it (#1527).

import type ConeRecordStorePort from '../../../src/ports/ConeRecordStorePort.ts';
import type ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import type ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import OrdinalGeometry from '../../../src/domain/retained/OrdinalGeometry.ts';
import RetainedGraphManifest from '../../../src/domain/retained/RetainedGraphManifest.ts';

/**
 * Opens retained graph manifests from the cone record store (#815): the live
 * basis under a head, or the bases a lane retains as checkpoints. Opening
 * reads the basis bundle only; no record is read and nothing is copied.
 */
export default class RetainedGraphManifestReader {
  readonly #store: ConeRecordStorePort;
  readonly #geometry: OrdinalGeometry;

  /** `geometry` defaults to the one the layout stores; any other fails closed when a manifest opens. */
  constructor(options: { readonly store: ConeRecordStorePort; readonly geometry?: OrdinalGeometry }) {
    this.#store = options.store;
    this.#geometry = options.geometry ?? OrdinalGeometry.dotPages();
  }

  /** The manifest of the basis published under `head`, or null when the clone has none. */
  async open(head: ConeBasisHead): Promise<RetainedGraphManifest | null> {
    const stored = await this.#store.readBasis(head);
    return stored === null ? null : this.#manifestOf(stored.basis);
  }

  /** The manifests of the bases `lane` retains, oldest first. */
  async retained(lane: string): Promise<readonly RetainedGraphManifest[]> {
    return (await this.#store.readRetainedBases(lane)).map((stored) => this.#manifestOf(stored.basis));
  }

  #manifestOf(basis: ConeBasis): RetainedGraphManifest {
    return new RetainedGraphManifest({ layout: this.#store.recordLayout(), geometry: this.#geometry, basis });
  }
}
