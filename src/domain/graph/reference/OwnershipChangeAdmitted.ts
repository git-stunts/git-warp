/** Local admission finds no observed ownership fact that the change would invalidate (#819). */
export default class OwnershipChangeAdmitted {
  static readonly INSTANCE: OwnershipChangeAdmitted = new OwnershipChangeAdmitted();

  private constructor() {
    Object.freeze(this);
  }
}
