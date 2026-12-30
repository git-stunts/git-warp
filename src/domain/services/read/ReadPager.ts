import type EntityAdmission from '../../api/EntityAdmission.ts';
import type CompleteCoverage from '../../api/CompleteCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type OpticReading from '../../api/OpticReading.ts';
import type ReadBudgetStop from './ReadBudgetStop.ts';
import type ReadMeter from './ReadMeter.ts';

/** How a page ends: at a position with more to read, at the end, or at its record limit. */
export type PageEnd<Position> = Position | CompleteCoverage | ReadBudgetStop<Position>;

/**
 * Reads one page of a paged question under one fixed basis (#1052): at most `size` readings
 * from `from`, charging each record it reads to `meter`. Each kind of
 * paged question has its own pager, which names its own position type.
 */
export default abstract class ReadPager<Position> {
  abstract page(from: Position, size: number, meter: ReadMeter): AsyncGenerator<OpticReading | OpticEdgeReading | EntityAdmission, PageEnd<Position>, undefined>;
}
