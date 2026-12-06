import WarpReadGrantError from '../errors/WarpReadGrantError.ts';
import ReadBudget from './ReadBudget.ts';

type WarpReadGrantFields = {
  readonly authority: string;
  readonly budget: ReadBudget;
};

/** Permits one non-traversal read within its approved budget. */
export default class WarpReadGrant {
  readonly authority: string;
  readonly budget: ReadBudget;

  constructor(fields: WarpReadGrantFields) {
    if (typeof fields.authority !== 'string' || fields.authority.length === 0 || !(fields.budget instanceof ReadBudget)) {
      throw new WarpReadGrantError('A read grant needs authority evidence and a read budget');
    }
    this.authority = fields.authority;
    this.budget = fields.budget;
    Object.freeze(this);
  }
}
