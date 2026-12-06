import WarpReadGrantError from '../errors/WarpReadGrantError.ts';
import type ReadBudget from './ReadBudget.ts';
import TraversalAperture from './TraversalAperture.ts';
import WarpReadGrant from './WarpReadGrant.ts';

type WarpTraversalReadGrantFields = {
  readonly authority: string;
  readonly budget: ReadBudget;
  readonly aperture: TraversalAperture;
};

/** Authorizes one traversal page under an explicit policy aperture and budget. */
export default class WarpTraversalReadGrant {
  readonly authority: string;
  readonly budget: ReadBudget;
  readonly #aperture: TraversalAperture;

  constructor(fields: WarpTraversalReadGrantFields) {
    const { authority, budget } = new WarpReadGrant(fields);
    const { aperture } = fields;
    if (!TraversalAperture.is(aperture)) {
      throw new WarpReadGrantError('A traversal read grant needs a TraversalAperture');
    }
    this.authority = authority;
    this.budget = budget;
    this.#aperture = aperture;
    Object.freeze(this);
  }

  static is(grant: WarpTraversalReadGrant | WarpReadGrant): grant is WarpTraversalReadGrant {
    return grant instanceof WarpTraversalReadGrant && #aperture in grant;
  }

  get aperture(): TraversalAperture {
    return this.#aperture;
  }
}
