import type Coordinate from './Coordinate.ts';
import type WriteAdmission from './WriteAdmission.ts';
import type WriteOccurrence from './WriteOccurrence.ts';
import type WritePublication from './WritePublication.ts';

/**
 * Published and retained: custody holds the evidence in the repository, and `coordinate` binds the
 * observation that justified the write. Retention survives the end of the process; it is not
 * hardened against power loss (`docs/operations/README.md`, "Failure model").
 */
export default class RetainedWriteReceipt {
  readonly operation: 'write' = 'write';
  readonly publicationStatus: 'published' = 'published';
  readonly graph: string;
  readonly writer: string;
  readonly outcome: WriteAdmission;
  readonly occurrences: readonly WriteOccurrence[];
  readonly publication: WritePublication;
  readonly coordinate: Coordinate;

  constructor(fields: {
    readonly graph: string;
    readonly writer: string;
    readonly outcome: WriteAdmission;
    readonly occurrences: readonly WriteOccurrence[];
    readonly publication: WritePublication;
    readonly coordinate: Coordinate;
  }) {
    this.graph = fields.graph;
    this.writer = fields.writer;
    this.outcome = fields.outcome;
    this.occurrences = Object.freeze([...fields.occurrences]);
    this.publication = fields.publication;
    this.coordinate = fields.coordinate;
    Object.freeze(this);
  }
}
