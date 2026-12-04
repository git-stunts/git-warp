import ConeRecordError from '../../errors/ConeRecordError.ts';
import OwnedReferencePatchObstruction from '../OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../OwnedReferenceStateObstruction.ts';
import ConeObstruction from './ConeObstruction.ts';

/**
 * A cone fold met an owned graph reference while owned-reference admission is
 * closed (#1200 ruling M6, #819 F-8): a patch that carries an owned attach,
 * or cone records that already hold an owned fact. Nothing is staged or
 * published; the patch stays in its writer chain.
 */
export default class ConeOwnedReferenceObstruction extends ConeObstruction {
  readonly code = 'E_GRAPH_REFERENCE_ADMISSION_CLOSED';
  readonly refusal: OwnedReferencePatchObstruction | OwnedReferenceStateObstruction;

  constructor(refusal: OwnedReferencePatchObstruction | OwnedReferenceStateObstruction) {
    super();
    if (!(refusal instanceof OwnedReferencePatchObstruction) && !(refusal instanceof OwnedReferenceStateObstruction)) {
      throw new ConeRecordError('A cone owned-reference obstruction needs an owned-reference refusal');
    }
    this.refusal = refusal;
    Object.freeze(this);
  }

  describe(): string {
    return this.refusal.describe();
  }
}
