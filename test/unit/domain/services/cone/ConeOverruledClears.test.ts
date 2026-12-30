/** #1669: the clears of a register that a concurrent write overruled. */
import { describe, expect, it } from 'vitest';
import { LWWRegister } from '../../../../../src/domain/crdt/LWW.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeConcurrency from '../../../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeConcurrentSet from '../../../../../src/domain/services/cone/ConeConcurrentSet.ts';
import ConeElementEffect from '../../../../../src/domain/services/cone/ConeElementEffect.ts';
import ConeLifecycleEvent from '../../../../../src/domain/services/cone/ConeLifecycleEvent.ts';
import ConeNodeRecord from '../../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeObservation from '../../../../../src/domain/services/cone/ConeObservation.ts';
import ConeOverruledClears from '../../../../../src/domain/services/cone/ConeOverruledClears.ts';
import ConeRegisterTurn from '../../../../../src/domain/services/cone/ConeRegisterTurn.ts';
import ObservedWriteFrontier from '../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../src/domain/types/ObservedWriterHead.ts';
import type { PropValue } from '../../../../../src/domain/types/PropValue.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../../../../src/domain/utils/previousEvents.ts';

const SHA = 'a'.repeat(40);
const event = (index: number): EventId => new EventId(1, `w${String(index).padStart(5, '0')}`, SHA, 0);
const sees = (...seen: EventId[]): ConeObservation => ConeObservation.ofWrite(
  new ObservedWriteFrontier('lane', seen.map((one) => new ObservedWriterHead(one.writerId, one.patchSha, one.lamport))), 'later', 9,
);
const atLimit = Array.from({ length: PREVIOUS_EVENTS_LIMIT }, (_unused, index) => event(index));

describe('ConeOverruledClears', () => {
  it('keeps its events in event order and drops the ones that a write observed', () => {
    const held = ConeOverruledClears.none().after(sees(), [event(2), event(1)]);
    expect(held.events).toEqual([event(1), event(2)]);
    expect(held.after(sees(event(1)), []).events).toEqual([event(2)]);
    expect(held.after(sees(event(1), event(2)), []).isEmpty()).toBe(true);
    expect(held.isEmpty()).toBe(false);
  });

  it('holds as many events as a link, and says when one more passed that limit', () => {
    const full = new ConeOverruledClears(atLimit);
    expect(full.after(sees(event(0)), [event(PREVIOUS_EVENTS_LIMIT)])).toMatchObject({ limitPassed: false });
    const passed = full.after(sees(), [event(PREVIOUS_EVENTS_LIMIT)]);
    expect(passed).toMatchObject({ limitPassed: true, events: [] });
    expect(passed.isEmpty()).toBe(false);
    expect(passed.after(sees(...atLimit), [])).toBe(passed);
  });

  it('compares its events and its limit', () => {
    const one = new ConeOverruledClears([event(1)]);
    expect(one.equals(new ConeOverruledClears([event(1)]))).toBe(true);
    expect(one.equals(new ConeOverruledClears([event(2)]))).toBe(false);
    expect(one.equals(new ConeOverruledClears([event(1), event(2)]))).toBe(false);
    expect(ConeOverruledClears.none().equals(new ConeOverruledClears(null))).toBe(false);
  });

  it('refuses what is not a list of events within the limit', () => {
    // @ts-expect-error JavaScript callers can pass a value that is no array.
    expect(() => new ConeOverruledClears({})).toThrowError(ConeRecordError);
    // @ts-expect-error JavaScript callers can pass entries that are no events.
    expect(() => new ConeOverruledClears([{}])).toThrowError(ConeRecordError);
    expect(() => new ConeOverruledClears([...atLimit, event(PREVIOUS_EVENTS_LIMIT)])).toThrow('at most 4096');
  });
});

describe('ConeConcurrency with overruled clears', () => {
  const sets = { registers: new Map(), lifecycle: ConeConcurrentSet.empty<ConeLifecycleEvent>() };
  const held = new ConeOverruledClears([event(1)]);

  it('is not empty or equal to a concurrency without them, and forgets a register that has none', () => {
    const empty = ConeConcurrency.empty();
    const with1 = empty.withOverruledClears('k', held);
    expect(with1.isEmpty()).toBe(false);
    expect(with1.equals(empty)).toBe(false);
    expect(empty.equals(with1)).toBe(false);
    expect(with1.equals(new ConeConcurrency({ ...sets, overruledClears: new Map([['k', held]]) }))).toBe(true);
    expect(with1.withOverruledClears('k', ConeOverruledClears.none()).equals(empty)).toBe(true);
    expect(empty.withOverruledClears('k', ConeOverruledClears.none())).toBe(empty);
    expect(with1.hint()).toEqual({ racedKeys: [], lifecycleRaced: false });
  });

  it('keeps them in key order through a later write of another register', () => {
    const both = ConeConcurrency.empty().withOverruledClears('b', held).withOverruledClears('a', held);
    expect([...both.withRegisterClear('c', sees()).allOverruledClears.keys()]).toEqual(['a', 'b']);
  });

  it('refuses a map that names a register without an overruled clear', () => {
    // @ts-expect-error JavaScript callers can pass a value that is no Map.
    expect(() => new ConeConcurrency({ ...sets, overruledClears: {} })).toThrow('must be a Map');
    // @ts-expect-error JavaScript callers can pass entries of another type.
    expect(() => new ConeConcurrency({ ...sets, overruledClears: new Map([['k', []]]) })).toThrowError(ConeRecordError);
    expect(() => new ConeConcurrency({ ...sets, overruledClears: new Map([['k', ConeOverruledClears.none()]]) })).toThrowError(ConeRecordError);
  });

  it('refuses a patch clear that names no event', () => {
    const lifecycle = new ConeLifecycleEvent({ event: event(1), role: 'edit', causal: true });
    // @ts-expect-error JavaScript callers can pass entries that are no events.
    expect(() => new ConeElementEffect(lifecycle, new Map(), new Map([['k', {}]]))).toThrowError(ConeRecordError);
  });
});

describe('ConeRegisterTurn', () => {
  const record = (register: LWWRegister<PropValue>): ConeNodeRecord => new ConeNodeRecord({ ...ConeNodeRecord.empty('n').fields(), props: new Map([['k', register]]) });
  const clear = event(1);
  const late = new EventId(9, 'z', SHA, 0);
  const cleared = record(LWWRegister.clear<PropValue>(clear));
  const set = record(LWWRegister.set<PropValue>(late, 1));

  it('keeps the clear that a write displaced, unless the write observed it', () => {
    const settled = (observation: ConeObservation): ConeConcurrency => new ConeRegisterTurn({ before: cleared, after: set, observation }).settle(ConeConcurrency.empty(), 'k', null);
    expect(settled(sees()).overruledClears('k').events).toEqual([clear]);
    expect(settled(sees(clear)).isEmpty()).toBe(true);
  });

  it('keeps a clear that loses when it is folded, unless an earlier write observed it', () => {
    const turn = new ConeRegisterTurn({ before: set, after: set, observation: sees() });
    expect(turn.settle(ConeConcurrency.empty(), 'k', clear).overruledClears('k').events).toEqual([clear]);
    const known = ConeConcurrency.empty().withRegisterClear('k', sees(clear));
    expect(turn.settle(known, 'k', clear).overruledClears('k').isEmpty()).toBe(true);
  });

  it('does not keep a clear that holds the register', () => {
    const first = new ConeRegisterTurn({ before: ConeNodeRecord.empty('n'), after: cleared, observation: sees() });
    expect(first.settle(ConeConcurrency.empty(), 'k', clear).isEmpty()).toBe(true);
    const loser = new ConeRegisterTurn({ before: cleared, after: cleared, observation: sees() });
    expect(loser.settle(ConeConcurrency.empty(), 'k', null).isEmpty()).toBe(true);
  });
});
