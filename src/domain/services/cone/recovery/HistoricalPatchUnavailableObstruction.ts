import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type { EventId } from '../../../utils/EventId.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeRecoveryObstruction, { type ConeRecoveryReason } from '../ConeRecoveryObstruction.ts';

/** Obstruction code returned when a required historical resurrection patch is unavailable (#1483). */
export const E_HISTORICAL_PATCH_UNAVAILABLE = 'E_HISTORICAL_PATCH_UNAVAILABLE';

/**
 * A required historical resurrection patch was unavailable during frontier
 * derivation or incremental coverage extension (#1483). Nothing is staged or
 * published; any prior verified derivation stays intact.
 */
export default class HistoricalPatchUnavailableObstruction extends ConeObstruction {
  readonly code = E_HISTORICAL_PATCH_UNAVAILABLE;
  readonly recovery: ConeRecoveryObstruction;

  constructor(recovery: ConeRecoveryObstruction) {
    super();
    if (!(recovery instanceof ConeRecoveryObstruction)) {
      throw new ConeRecordError('HistoricalPatchUnavailableObstruction requires a ConeRecoveryObstruction', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    this.recovery = recovery;
    Object.freeze(this);
  }

  get event(): EventId {
    return this.recovery.event;
  }

  get reason(): ConeRecoveryReason {
    return this.recovery.reason;
  }

  describe(): string {
    return this.recovery.describe();
  }
}
