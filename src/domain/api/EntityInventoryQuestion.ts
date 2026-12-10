import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';

/** Asks for admitted entity occurrences in deterministic order at one basis. */
export default class EntityInventoryQuestion extends PagedOpticQuestion {
  static readonly NAME = 'entity.inventory/v1';
  readonly name = EntityInventoryQuestion.NAME;

  constructor(pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): EntityInventoryQuestion {
    return new EntityInventoryQuestion(pageSize);
  }
}
