import WarpReadGrantError from '../errors/WarpReadGrantError.ts';
import ReadBudget from './ReadBudget.ts';
import TraversalAperture from './TraversalAperture.ts';

type WarpReadGrantFields = {
  readonly authority: string;
  readonly budget: ReadBudget;
  /** The traversal aperture the grant authorizes; omitted or null authorizes the aperture the request named. */
  readonly aperture?: TraversalAperture | null;
};

/**
 * An access decision permitting one read, within its approved budget. For a traversal, the
 * port saw the whole requested aperture. A grant with no `aperture` authorizes exactly that
 * aperture, never everything reachable from the origin. A grant with an `aperture` authorizes
 * that one: the read evaluates the requested aperture only if the authorized one covers it,
 * and is refused otherwise. A restriction the grant cannot express is the port's to refuse.
 */
export default class WarpReadGrant {
  readonly authority: string;
  readonly budget: ReadBudget;
  /** The traversal aperture this grant authorizes, or null for the aperture the request named. */
  readonly aperture: TraversalAperture | null;

  constructor(fields: WarpReadGrantFields) {
    if (typeof fields.authority !== 'string' || fields.authority.length === 0 || !(fields.budget instanceof ReadBudget)) {
      throw new WarpReadGrantError('A read grant needs authority evidence and a read budget');
    }
    this.authority = fields.authority;
    this.budget = fields.budget;
    this.aperture = requireAperture(fields.aperture ?? null);
    Object.freeze(this);
  }
}

function requireAperture(aperture: TraversalAperture | null): TraversalAperture | null {
  if (aperture !== null && !(aperture instanceof TraversalAperture)) {
    throw new WarpReadGrantError('A read grant aperture must be a TraversalAperture or null');
  }
  return aperture;
}
