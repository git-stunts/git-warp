import ConeRecordError from '../../../errors/ConeRecordError.ts';
import ConeObstruction from '../ConeObstruction.ts';
import { requireIdentity } from '../ConeRecordValidation.ts';
import ConeRoot from '../ConeRoot.ts';

/** Obstruction code returned when a required persisted `ConeDotPage` record cannot be read (#1483). */
export const E_CONE_DOT_PAGE_UNAVAILABLE = 'E_CONE_DOT_PAGE_UNAVAILABLE';

/**
 * A persisted `ConeDotPage` record required for exact historical dot
 * membership verification or incremental coverage extension is unavailable
 * (#1483). Nothing is fabricated or published; any prior verified derivation
 * stays intact.
 */
export default class ConeDotPageUnavailableObstruction extends ConeObstruction {
  readonly code = E_CONE_DOT_PAGE_UNAVAILABLE;
  readonly root: ConeRoot;
  readonly detail: string;

  constructor(fields: Readonly<{ readonly root: ConeRoot; readonly detail: string }>) {
    super();
    if (!(fields.root instanceof ConeRoot)) {
      throw new ConeRecordError('ConeDotPageUnavailableObstruction requires a ConeRoot', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    this.root = fields.root;
    this.detail = requireIdentity(fields.detail, 'detail');
    Object.freeze(this);
  }

  describe(): string {
    const rootLabel = this.root.isEmpty() ? '(empty)' : this.root.revision();
    return `Required ConeDotPage records at root ${rootLabel} are unavailable (${this.detail}); restore retained cone objects or rebuild from authoritative writer chains`;
  }
}
