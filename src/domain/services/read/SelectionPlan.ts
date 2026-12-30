import type PresenceCriteria from '../../api/PresenceCriteria.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import type { ConeSelectionDirectoryAddress } from '../cone/ConeRecordKey.ts';
import type { PageRecordRead } from './ConeDirectoryChunks.ts';
import type ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import type SelectionDecision from './SelectionDecision.ts';

/** Decides elements by id for one page: one decision for each id that has the records it needs. */
export type SelectionDecider<Reading> = (ids: readonly string[]) => Promise<readonly SelectionDecision<Reading>[] | ReadBudgetExhausted>;

/**
 * What a `ConeSelectionPager` must know about the elements it selects (#816 S4): which directory
 * it walks, which indexes it intersects, and how the records decide an element. One plan is for
 * nodes and one for edges.
 */
export default abstract class SelectionPlan<Reading> {
  /** The directory whose chunks and marks the walk follows. */
  abstract readonly directory: ConeSelectionDirectoryAddress;
  /** The indexes that a selected element is a member of, in the order the walk reads their blocks. */
  abstract readonly indexes: readonly SelectionIndex[];
  /** What a refusal calls the cursor. */
  abstract readonly cursor: string;

  /** The presence indexes of what each element must show: one for each property key, then byte content. */
  protected static presenceOf(criteria: PresenceCriteria): readonly SelectionIndex[] {
    return Object.freeze([
      ...criteria.properties.map((key) => SelectionIndex.property(key)),
      ...(criteria.content ? [SelectionIndex.content()] : []),
    ]);
  }

  /** Why the block of `index` at a marked position cannot be what the fold wrote, or null when it can. A block that is not stored is null. */
  abstract blockDefect(index: SelectionIndex, block: OrdinalBitmapBlock | null): string | null;

  /** A decider for one page, which reads records through `read` and keeps nothing after the page. */
  abstract decider(read: PageRecordRead): SelectionDecider<Reading>;

  /** The canonical bytes of the reading of the element `id`, which the observer pays. */
  abstract bytes(id: string): number;
}
