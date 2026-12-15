import ConeObstruction from './ConeObstruction.ts';

/** Obstruction code returned when a writer ref covered by a current read vanishes (#1484). */
export const E_WRITER_REF_DELETED = 'E_WRITER_REF_DELETED';

/**
 * A writer ref covered by the candidate basis or observed in the opening pass
 * vanished from the live writer namespace (#1484). Current reads fail closed
 * rather than silently dropping the writer's history.
 */
export default class ConeWriterDeletedObstruction extends ConeObstruction {
  readonly code = E_WRITER_REF_DELETED;
  readonly lane: string;
  readonly writerId: string;

  constructor(lane: string, writerId: string) {
    super();
    this.lane = lane;
    this.writerId = writerId;
    Object.freeze(this);
  }

  describe(): string {
    return `Writer ref ${this.writerId} of lane ${this.lane} was deleted; restore the writer ref or run an explicit verified rebuild`;
  }
}
