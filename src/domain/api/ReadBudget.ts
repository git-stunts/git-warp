import ReadBudgetError from '../errors/ReadBudgetError.ts';

/**
 * Finite limits on one read: records it may read, value bytes it may emit, and work it may do. A
 * read checks each reading against `bytes`. It counts the canonical bytes of the reading's present
 * value and of each value its register pluralities carry (the winner and each sibling). Property readings omit identifier and
 * key bytes, and lifecycle pluralities omit writer lists. Inventory charges the canonical bytes
 * of the complete admission, including its occurrence, representation, initial properties, origin and ordering. A read charges the records it
 * reads against `records`: a node or property read takes one record, which every budget allows,
 * and an edge read takes up to three. Entity inventory pages charge one unit of work per writer
 * tally or admission index record fetched, including look-ahead. Resumes retain the first grant's limit.
 * A structural fold charges its family walk and endpoint lookups against both records and work.
 * A witness sequence also limits its record reads by work.
 */
export default class ReadBudget {
  readonly records: number;
  readonly bytes: number;
  readonly work: number;

  private constructor(limits: { readonly records: number; readonly bytes: number; readonly work: number }) {
    if (!isValidLimits(limits)) {
      throw new ReadBudgetError('A read budget needs finite positive limits');
    }
    this.records = limits.records;
    this.bytes = limits.bytes;
    this.work = limits.work;
    Object.freeze(this);
  }

  static of(limits: { readonly records: number; readonly bytes: number; readonly work: number }): ReadBudget {
    return new ReadBudget(limits);
  }
}

function isValidLimits(limits: { readonly records: number; readonly bytes: number; readonly work: number }): boolean {
  if (typeof limits !== 'object' || limits === null) {
    return false;
  }
  return [limits.records, limits.bytes, limits.work].every((limit) => Number.isSafeInteger(limit) && limit > 0);
}
