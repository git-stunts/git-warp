import type { LWWRegister } from '../../crdt/LWW.ts';
import type { PropValue } from '../../types/PropValue.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import type { EventId } from '../../utils/EventId.ts';
import ConeConcurrency from './ConeConcurrency.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import { sameEvent, sameMembers, sameRegisters } from './ConeRecordEquality.ts';
import { registerClearOf, requireAdmittedEvent, requireDots, requireEventOrNull, requireIdentity, requireRegisters } from './ConeRecordValidation.ts';

/** Constructor fields of a node record. */
export type ConeNodeRecordFields = {
  readonly nodeId: string;
  /** Every dot that ever added this node, live or tombstoned. */
  readonly addDots: ReadonlySet<string>;
  /** Every dot a remove of this node named, including dots not yet added here. */
  readonly tombstones: ReadonlySet<string>;
  readonly birth: EventId | null;
  readonly clear: EventId | null;
  /** Property key (not encoded) to its LWW register. */
  readonly props: ReadonlyMap<string, LWWRegister<PropValue>>;
  /** The node's concurrent register writes and lifecycle effects; none when omitted. */
  readonly concurrency?: ConeConcurrency;
};

/**
 * Everything the join rules know about one node: its OR-Set membership
 * evidence, its birth and clear events (current reducers leave the legacy
 * pending-remove list empty, so records do not carry it), its property
 * registers and its concurrency. Its incident edges live in the adjacency
 * selection blocks (#816 S2), so a hub's record stays small.
 *
 * Records hold no derived visibility; readers compute it from records.
 */
export default class ConeNodeRecord {
  readonly nodeId: string;
  readonly #addDots: ReadonlySet<string>;
  readonly #tombstones: ReadonlySet<string>;
  readonly birth: EventId | null;
  readonly clear: EventId | null;
  readonly #props: ReadonlyMap<string, LWWRegister<PropValue>>;
  readonly concurrency: ConeConcurrency;

  /** A detached snapshot of every add dot. */
  get addDots(): ReadonlySet<string> {
    return new Set(this.#addDots);
  }

  /** A detached copy of the retained tombstones. */
  get tombstones(): ReadonlySet<string> {
    return new Set(this.#tombstones);
  }

  /** Detached registers, including their composite property values. */
  get props(): ReadonlyMap<string, LWWRegister<PropValue>> {
    return requireRegisters(this.#props);
  }

  /** The event of the write that register `key` holds, or null when it holds none; it copies no register (#1665). */
  registerEvent(key: string): EventId | null {
    return requireAdmittedEvent(this.#props.get(key)?.eventId, 'property register');
  }

  /** The event of the clear that register `key` holds, or null when its last write is no clear. */
  registerClear(key: string): EventId | null {
    return registerClearOf(this.#props.get(key));
  }

  constructor(fields: ConeNodeRecordFields) {
    this.nodeId = requireIdentity(fields.nodeId, 'nodeId');
    this.#addDots = requireDots(fields.addDots, 'addDots');
    this.#tombstones = requireDots(fields.tombstones, 'tombstones');
    this.birth = requireEventOrNull(fields.birth, 'birth');
    this.clear = requireEventOrNull(fields.clear, 'clear');
    this.#props = requireRegisters(fields.props);
    this.concurrency = requireConcurrency(fields.concurrency);
    Object.freeze(this);
  }

  /** The record of a node no operation has named yet. */
  static empty(nodeId: string): ConeNodeRecord {
    return new ConeNodeRecord({
      nodeId, addDots: new Set(), tombstones: new Set(), birth: null, clear: null, props: new Map(),
    });
  }

  key(): ConeRecordKey {
    return ConeRecordKey.forNode(this.nodeId);
  }

  /** The add dots no remove of this node has observed. */
  liveDots(): ReadonlySet<string> {
    return new Set([...this.#addDots].filter((dot) => !this.#tombstones.has(dot)));
  }

  /** OR-Set membership: at least one add dot is not tombstoned. */
  isAlive(): boolean {
    return this.liveDots().size > 0;
  }

  /** This record with `concurrency` retained. */
  withConcurrency(concurrency: ConeConcurrency): ConeNodeRecord {
    return new ConeNodeRecord({ ...this.fields(), concurrency });
  }

  /** True when no operation has left any evidence in this record. */
  isEmpty(): boolean {
    return this.equals(ConeNodeRecord.empty(this.nodeId));
  }

  /**
   * True when both records hold the same join state for the node:
   * membership, lifecycle, property registers and concurrency. Edges live in
   * the adjacency selection blocks (#816 S2), so an edge another writer adds
   * to this node does not change its record.
   */
  equals(other: ConeNodeRecord): boolean {
    return other.nodeId === this.nodeId && this.sameMembership(other) && this.sameLifecycle(other)
      && sameRegisters(other.#props, this.#props) && other.concurrency.equals(this.concurrency);
  }

  /** The constructor fields of this record, for derived copies. */
  fields(): ConeNodeRecordFields {
    return {
      nodeId: this.nodeId, addDots: this.addDots, tombstones: this.tombstones, birth: this.birth,
      clear: this.clear, props: this.props, concurrency: this.concurrency,
    };
  }

  private sameMembership(other: ConeNodeRecord): boolean {
    return sameMembers(other.#addDots, this.#addDots) && sameMembers(other.#tombstones, this.#tombstones);
  }

  private sameLifecycle(other: ConeNodeRecord): boolean {
    return sameEvent(other.birth, this.birth) && sameEvent(other.clear, this.clear);
  }
}

function requireConcurrency(concurrency: ConeConcurrency | undefined): ConeConcurrency {
  if (concurrency === undefined) {
    return ConeConcurrency.empty();
  }
  if (!(concurrency instanceof ConeConcurrency)) {
    throw new ConeRecordError('Cone record concurrency must be a ConeConcurrency');
  }
  return concurrency;
}
