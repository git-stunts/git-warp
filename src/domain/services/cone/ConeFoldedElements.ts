import { Dot } from '../../crdt/Dot.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeDotPage from './ConeDotPage.ts';
import ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeNodeRecord from './ConeNodeRecord.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** A node or edge record: an element whose adds a dot can tag. */
export type ConeElementRecord = ConeNodeRecord | ConeEdgeRecord;

/** Constructor fields of the elements of one fold. */
export type ConeFoldedElementsFields = {
  readonly session: ConeFoldSession;
  /** The records before the patch. */
  readonly before: ConeRecordSnapshot;
  /** Every node and edge record of the patch's footprint after the patch. */
  readonly nodes: readonly ConeNodeRecord[];
  readonly edges: readonly ConeEdgeRecord[];
  /** The dot pages the patch changed. */
  readonly dots: readonly ConeDotPage[];
};

/** The node and edge records of one folded patch, before and after it, and the dot pages it changed. */
export default class ConeFoldedElements {
  readonly before: ConeRecordSnapshot;
  readonly nodes: readonly ConeNodeRecord[];
  readonly edges: readonly ConeEdgeRecord[];
  readonly dots: readonly ConeDotPage[];
  readonly #session: ConeFoldSession;
  readonly #after: ReadonlyMap<string, ConeElementRecord>;

  constructor(fields: ConeFoldedElementsFields) {
    this.before = fields.before;
    this.nodes = Object.freeze([...fields.nodes]);
    this.edges = Object.freeze([...fields.edges]);
    this.dots = Object.freeze([...fields.dots]);
    this.#session = fields.session;
    this.#after = new Map([...this.nodes, ...this.edges].map((record) => [record.key().toString(), record]));
    Object.freeze(this);
  }

  /**
   * The records after the patch of the other elements that `dot`, an add-dot
   * of `record`, tagged (a legacy shared dot, #1022). The dot's page and
   * those records are read only here, so a fold that takes no member out of
   * a block reads nothing more.
   *
   * The element holds the dot, so its page claims the dot for the element,
   * and every other owner that the claim names has a record. A store without
   * them is corrupt (E_CONE_RECORD_CORRUPT): read as empty, it would drop a
   * matching element from the index (BP-F-1). `act` names what the fold does,
   * for the refusal.
   */
  async otherOwners(dot: Dot, record: ConeElementRecord, act: string): Promise<readonly ConeElementRecord[]> {
    const { set, name, element } = identityOf(record);
    const pageIndex = ConeDotPage.pageOf(dot.counter);
    const changed = this.dots.find((page) => page.set === set && page.writerId === dot.writerId && page.pageIndex === pageIndex);
    const page = changed ?? (await this.#session.read([ConeRecordKey.forDotPage(set, dot.writerId, pageIndex)])).dotPage(set, dot.writerId, pageIndex);
    const { owners } = page.claim(dot.counter);
    const context = { [name]: element, dot: Dot.encode(dot) };
    if (!owners.has(element)) {
      throw corrupt(`${act} that its dot page does not claim for the ${set}`, context);
    }
    const keys = [...owners].filter((owner) => owner !== element)
      .map((owner) => ({ owner, key: set === 'node' ? ConeRecordKey.forNode(owner) : ConeRecordKey.forEdge(owner) }));
    const stored = await this.#session.read(keys.map(({ key }) => key).filter((key) => !this.#after.has(key.toString())));
    return keys.map(({ owner, key }) => {
      const other = this.#after.get(key.toString()) ?? stored.get(key);
      if (!(other instanceof ConeNodeRecord || other instanceof ConeEdgeRecord)) {
        throw corrupt(`${act} whose other holder has no ${set} record`, { ...context, owner });
      }
      return other;
    });
  }
}

function identityOf(record: ConeElementRecord): { readonly set: 'node' | 'edge'; readonly name: 'nodeId' | 'edgeKey'; readonly element: string } {
  return record instanceof ConeNodeRecord
    ? { set: 'node', name: 'nodeId', element: record.nodeId }
    : { set: 'edge', name: 'edgeKey', element: record.edgeKey };
}

function corrupt(message: string, context: Readonly<Record<string, string>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
