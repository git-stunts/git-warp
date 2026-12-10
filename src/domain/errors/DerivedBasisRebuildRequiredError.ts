import WarpError from './WarpError.ts';

/** Saved state reached an admission boundary without the current validation epoch. */
export default class DerivedBasisRebuildRequiredError extends WarpError {
  static readonly CODE = 'E_DERIVED_BASIS_REBUILD_REQUIRED';

  constructor(basis: string) {
    super('The saved basis requires an explicit verified rebuild', DerivedBasisRebuildRequiredError.CODE, {
      context: { basis },
    });
  }
}
