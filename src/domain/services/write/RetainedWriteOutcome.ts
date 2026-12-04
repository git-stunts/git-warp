import type ObservationCoordinate from '../custody/ObservationCoordinate.ts';
import { requireWriteCommit } from './WriteCommitText.ts';

/**
 * Custody retained this attempt's publication at `coordinate`. A later ask rebuilds the
 * receipt from the record only after custody shows that it still holds that exact core.
 */
export default class RetainedWriteOutcome {
  readonly commit: string;
  readonly coordinate: ObservationCoordinate;

  constructor(fields: { readonly commit: string; readonly coordinate: ObservationCoordinate }) {
    requireWriteCommit(fields.commit, 'A retained write outcome');
    this.commit = fields.commit;
    this.coordinate = fields.coordinate;
    Object.freeze(this);
  }
}
