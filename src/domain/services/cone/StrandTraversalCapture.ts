import type CapturedConeBasis from './CapturedConeBasis.ts';

/** A ref-only authorization identity whose descriptor is opened after a traversal receives a grant. */
export default class StrandTraversalCapture {
  readonly identity: string;
  readonly #resolve: () => Promise<CapturedConeBasis>;

  constructor(metadata: CapturedConeBasis, resolve: () => Promise<CapturedConeBasis>) {
    this.identity = metadata.identity;
    this.#resolve = resolve;
    Object.freeze(this);
  }

  async resolve(): Promise<CapturedConeBasis> { return await this.#resolve(); }
}
