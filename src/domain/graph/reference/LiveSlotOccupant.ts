import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import LiveGraphReference from './LiveGraphReference.ts';

/** A slot with no ownership facts, whose last-writer-wins live value is `reference` (#819, #1200 ruling M2). */
export default class LiveSlotOccupant {
  readonly reference: LiveGraphReference;

  constructor(reference: LiveGraphReference) {
    if (!(reference instanceof LiveGraphReference)) {
      throw new GraphReferenceError('A live slot occupant needs a live graph reference', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
    Object.freeze(this);
  }
}
