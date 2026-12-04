/** The end of a page read whose next record would pass its record budget (#1052). */
export default class ReadBudgetExhausted {
  static readonly INSTANCE: ReadBudgetExhausted = new ReadBudgetExhausted();

  private constructor() {
    Object.freeze(this);
  }
}
