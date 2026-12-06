import ConeRecordError from '../../errors/ConeRecordError.ts';
import OwnedReferenceMarkObstruction from '../OwnedReferenceMarkObstruction.ts';
import OwnedReferencePatchObstruction from '../OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../OwnedReferenceStateObstruction.ts';
import ConeObstruction from './ConeObstruction.ts';

/** What a cone refuses while owned-reference admission is closed. */
type ConeOwnedReferenceRefusal = OwnedReferencePatchObstruction | OwnedReferenceStateObstruction | OwnedReferenceMarkObstruction;

/**
 * A cone met an owned graph reference while owned-reference admission is
 * closed (#1200 ruling M6, #819 F-8): a patch that carries an owned attach,
 * cone records that already hold an owned fact, or a published basis whose
 * mark says it holds one (#1310). Nothing is staged or published; the patch
 * stays in its writer chain, and the basis stays where it was found.
 */
export default class ConeOwnedReferenceObstruction extends ConeObstruction {
  readonly code = 'E_GRAPH_REFERENCE_ADMISSION_CLOSED';
  readonly refusal: ConeOwnedReferenceRefusal;

  constructor(refusal: ConeOwnedReferenceRefusal) {
    super();
    if (!(refusal instanceof OwnedReferencePatchObstruction) && !(refusal instanceof OwnedReferenceStateObstruction)
      && !(refusal instanceof OwnedReferenceMarkObstruction)) {
      throw new ConeRecordError('A cone owned-reference obstruction needs an owned-reference refusal');
    }
    this.refusal = refusal;
    Object.freeze(this);
  }

  describe(): string {
    return this.refusal.describe();
  }
}
