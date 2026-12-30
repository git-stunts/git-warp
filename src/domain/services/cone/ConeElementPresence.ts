import { Dot } from '../../crdt/Dot.ts';
import type { LWWRegister } from '../../crdt/LWW.ts';
import { CONTENT_PROPERTY_KEY } from '../../graph/LegacyContentPropertyKeys.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import type { PropValue } from '../../types/PropValue.ts';
import ContentAttachmentProjection from '../ContentAttachmentProjection.ts';
import { predatesLifecycle } from '../state/ElementLifecycle.ts';
import ConeNodeRecord from './ConeNodeRecord.ts';
import type { ConeElementRecord } from './ConeFoldedElements.ts';

type Selector = { readonly index: SelectionIndex; readonly shown: boolean };

/**
 * What one node or edge record gives the presence indexes (#816 S3, #1293).
 *
 * The record *retains* a property index for each register it holds, shown or
 * not, and the content index when it holds the content handle's register. That
 * evidence only grows, so the blocks it allocates do not depend on fold
 * order. The record *shows* an index when the register is neither cleared
 * nor stale; the content index also needs a value that names byte content.
 *
 * A node shows a register without regard to its own liveness: its bits are
 * on all its add-dots, and a read intersects them with the `live` index. An
 * edge shows a register only while the edge itself is alive, and its bits
 * are on its representatives (#1288). A representative can be dead while the
 * edge lives, so a read must not intersect edge bits with `live`. Whether
 * the endpoints are alive stays a decision of the read.
 */
export default class ConeElementPresence {
  readonly addDots: readonly Dot[];
  /** The add-dots that carry the element's bits. */
  readonly carriers: readonly Dot[];
  readonly #selectors: ReadonlyMap<string, Selector>;

  private constructor(addDots: readonly Dot[], carriers: readonly Dot[], selectors: readonly Selector[]) {
    this.addDots = Object.freeze([...addDots]);
    this.carriers = Object.freeze([...carriers]);
    this.#selectors = new Map(selectors.map((selector) => [selector.index.toString(), selector]));
    Object.freeze(this);
  }

  static of(record: ConeElementRecord): ConeElementPresence {
    const addDots = [...record.addDots].map((encoded) => Dot.decode(encoded));
    if (record instanceof ConeNodeRecord) {
      const isCurrent = (register: LWWRegister<PropValue>): boolean => !predatesLifecycle(register.eventId, undefined, record.clear ?? undefined);
      return new ConeElementPresence(addDots, addDots, selectorsOf(record.props, isCurrent));
    }
    const alive = record.isAlive();
    const isCurrent = (register: LWWRegister<PropValue>): boolean =>
      !predatesLifecycle(register.eventId, record.birth ?? undefined, record.remove ?? undefined) && alive;
    return new ConeElementPresence(addDots, record.representatives(), selectorsOf(record.props, isCurrent));
  }

  /** The presence indexes that the record's registers retain. */
  indexes(): readonly SelectionIndex[] {
    return Object.freeze([...this.#selectors.values()].map(({ index }) => index));
  }

  /** True when the record holds the register that `index` reads. */
  retains(index: SelectionIndex): boolean {
    return this.#selectors.has(index.toString());
  }

  /** True when the element is a member of `index`. */
  shows(index: SelectionIndex): boolean {
    return this.#selectors.get(index.toString())?.shown === true;
  }

  /** True when `dot` carries the element's bit in `index`. */
  carries(index: SelectionIndex, dot: Dot): boolean {
    const encoded = Dot.encode(dot);
    return this.shows(index) && this.carriers.some((carrier) => Dot.encode(carrier) === encoded);
  }
}

function selectorsOf(props: ReadonlyMap<string, LWWRegister<PropValue>>, isCurrent: (register: LWWRegister<PropValue>) => boolean): Selector[] {
  return [...props].flatMap(([key, register]) => {
    const shown = !register.cleared && isCurrent(register);
    const property = { index: SelectionIndex.property(key), shown };
    return key === CONTENT_PROPERTY_KEY
      ? [property, { index: SelectionIndex.content(), shown: shown && ContentAttachmentProjection.isHandle(register.value) }]
      : [property];
  });
}
