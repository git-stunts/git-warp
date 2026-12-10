import PageSizeError from '../errors/PageSizeError.ts';
import OpticQuestion from './OpticQuestion.ts';
import PageSize from './PageSize.ts';

/**
 * A question answered one page at a time (#1052): edges around a node, or a traversal. A page
 * holds at most `pageSize` readings; a completed page that did not reach the end carries a
 * continuation. The page size is not part of the question's identity, so a resume may ask
 * for pages of another size.
 */
export default abstract class PagedOpticQuestion extends OpticQuestion {
  readonly pageSize: PageSize;

  protected constructor(pageSize: PageSize) {
    super();
    if (!(pageSize instanceof PageSize)) {
      throw new PageSizeError('A pageable question needs a PageSize');
    }
    this.pageSize = pageSize;
  }

  /** The same question with pages of `pageSize`. */
  abstract withPageSize(pageSize: PageSize): PagedOpticQuestion;
}
