/** A slot with no ownership fact and no live value (#819). */
export default class EmptyReferenceSlot {
  static readonly INSTANCE: EmptyReferenceSlot = new EmptyReferenceSlot();

  private constructor() {
    Object.freeze(this);
  }
}
