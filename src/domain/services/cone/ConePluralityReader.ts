import { LWWRegister } from '../../crdt/LWW.ts';
import ConcurrentValue from '../../api/ConcurrentValue.ts';
import LifecyclePlurality, { type LifecycleElement } from '../../api/LifecyclePlurality.ts';
import type { PluralityCausality } from '../../api/PluralityCausality.ts';
import RegisterPlurality from '../../api/RegisterPlurality.ts';
import type { PropValue } from '../../types/PropValue.ts';
import { compareEventIds } from '../../utils/EventId.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeConcurrency from './ConeConcurrency.ts';
import type ConeConcurrentSet from './ConeConcurrentSet.ts';
import type ConeConcurrentValue from './ConeConcurrentValue.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import ConeEdgeRecord from './ConeEdgeRecord.ts';
import ConeLifecycleEvent from './ConeLifecycleEvent.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import { hydrateConeState } from './ConeStateHydration.ts';

/**
 * What a cone record's retained concurrency means to a Reading (#1039).
 *
 * A visible register reports plurality when writes it hides raced its LWW
 * winner: retained members other than the winner that the node's latest
 * clear has not made stale, plus any counted overflow. An element reports a
 * lifecycle plurality when its retained lifecycle effects hold both a remove
 * and an add or edit, which then raced each other.
 */
export default class ConePluralityReader {
  /** The plurality of the visible register `key` of a live node, or null. */
  static register(record: ConeNodeRecord | ConeEdgeRecord, key: string): RegisterPlurality | null {
    const winner = racingWinner(record, key);
    if (winner === null) {
      // The hint rules out a race, so the stored sibling set stays undecoded.
      return null;
    }
    const { stale, subject } = registerVisibility(record);
    if (stale(winner)) {
      // The node's latest clear hides the winner, and every sibling is older than the winner.
      return null;
    }
    const set = record.concurrency.register(key);
    const siblings = visibleSiblings(set, winner.eventId, stale);
    if (siblings.length + set.overflow === 0) {
      return null;
    }
    return new RegisterPlurality({
      subject,
      key,
      winner: new ConcurrentValue({ writer: winner.eventId.writerId, value: winner.value }),
      siblings: siblings.map((member) => new ConcurrentValue({ writer: member.event.writerId, value: member.value })),
      overflow: set.overflow,
      causality: causality(set),
    });
  }

  /** The delete-versus-edit plurality of a node, or null. */
  static node(record: ConeNodeRecord): LifecyclePlurality | null {
    return lifecycle({ kind: 'node', subject: record.nodeId }, record.concurrency);
  }

  /** The delete-versus-edit plurality of an edge, or null. */
  static edge(record: ConeEdgeRecord): LifecyclePlurality | null {
    return lifecycle({ kind: 'edge', from: record.from, to: record.to, label: record.label }, record.concurrency);
  }
}

function registerVisibility(record: ConeNodeRecord | ConeEdgeRecord) {
  if (record instanceof ConeEdgeRecord) {
    const state = hydrateConeState([], [record]);
    return {
      subject: EdgeRecord.fromLegacyEdge(record).id.toString(),
      stale: (value: LWWRegister<PropValue>) => state.isStaleEdgeRegister(record.edgeKey, value),
    };
  }
  const state = hydrateConeState([record], []);
  return {
    subject: record.nodeId,
    stale: (value: LWWRegister<PropValue>) => state.isStaleNodeRegister(record.nodeId, value),
  };
}

/** The members other than the winner that the node's latest clear has not made stale. */
function visibleSiblings(
  set: ConeConcurrentSet<ConeConcurrentValue>,
  winner: LWWRegister<PropValue>['eventId'],
  stale: (register: LWWRegister<PropValue>) => boolean,
): ConeConcurrentValue[] {
  return set.members.filter((member) => compareEventIds(member.event, winner) !== 0
    && !stale(new LWWRegister<PropValue>(member.event, member.value)));
}

/**
 * The visible register's LWW value when its set can hide anything (a second
 * member or a counted eviction, as the record's hint says without loading
 * the sets), else null.
 */
function racingWinner(record: ConeNodeRecord | ConeEdgeRecord, key: string): LWWRegister<PropValue> | null {
  const winner = record.props.get(key);
  const holdsRace = record.concurrency.hint().racedKeys.includes(key);
  return winner !== undefined && !winner.cleared && holdsRace && record.isAlive() ? winner : null;
}

function lifecycle(element: LifecycleElement, concurrency: ConeConcurrency): LifecyclePlurality | null {
  if (!concurrency.hint().lifecycleRaced) {
    return null;
  }
  const set = concurrency.lifecycle;
  const removedBy = writersOf(set, 'remove');
  const editedBy = writersOf(set, 'edit');
  if (removedBy.length === 0 || editedBy.length === 0) {
    return null;
  }
  return new LifecyclePlurality({ element, removedBy, editedBy, overflow: set.overflow, causality: causality(set) });
}

function writersOf(set: ConeConcurrentSet<ConeLifecycleEvent>, role: ConeLifecycleEvent['role']): string[] {
  const events = [...set.members, ...set.evicted.values()];
  return [...new Set(events.filter((member) => member instanceof ConeLifecycleEvent && member.role === role).map((member) => member.event.writerId))]
    .sort(compareStrings);
}

function causality<T extends ConeConcurrentValue | ConeLifecycleEvent>(set: ConeConcurrentSet<T>): PluralityCausality {
  return set.isUnderdetermined() ? 'underdetermined' : 'observed';
}
