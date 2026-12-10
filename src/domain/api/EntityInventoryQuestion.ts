import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';

/** Asks for admitted entity occurrences in deterministic order at one basis. */
export default class EntityInventoryQuestion extends PagedOpticQuestion {
  readonly name = 'entity.inventory/v1';

  constructor(pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): EntityInventoryQuestion {
    return new EntityInventoryQuestion(pageSize);
  }
}
