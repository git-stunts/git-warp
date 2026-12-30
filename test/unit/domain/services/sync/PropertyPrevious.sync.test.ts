/** #1334: the previous-version link of a property set arrives over the sync wire, with a missing link distinct from an empty one. */
import { describe, expect, it } from 'vitest';
import PatchError from '../../../../../src/domain/errors/PatchError.ts';
import { readSyncIngressPatch } from '../../../../../src/domain/services/sync/SyncIngressAdmission.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import PropSet from '../../../../../src/domain/types/ops/PropSet.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../../../../src/domain/utils/previousEvents.ts';

const SHA = 'c'.repeat(40);
const event = (lamport: number): EventId => new EventId(lamport, 'w1', SHA, 0);

/** The operations a receiver reads after `ops` crossed an HTTP sync response as JSON. */
function received(ops: readonly object[]): readonly object[] {
  const sent = { ...new Patch({ writer: 'w1', lamport: 5, context: {}, ops: [] }), context: {}, ops };
  return readSyncIngressPatch({ writerId: 'w1', sha: SHA, patch: JSON.parse(JSON.stringify(sent)) }).ops;
}

describe('previous events over sync', () => {
  it('reads each link of a received patch as events, and an old operation without the field as missing', () => {
    const [none, first, linked] = received([
      new PropSet('n', 'old', 1),
      new PropSet({ node: 'n', key: 'first', value: 1, previous: [] }),
      new PropSet({ node: 'n', key: 'linked', value: 1, previous: [event(2), event(1)] }),
    ]);
    expect(none).toBeInstanceOf(PropSet);
    expect(none).not.toHaveProperty('previous');
    expect(first).toMatchObject({ previous: [] });
    expect(linked).toMatchObject({ previous: [event(1), event(2)] });
    expect((linked as PropSet).previous?.every((entry) => entry instanceof EventId)).toBe(true);
  });

  it('reads the link of a received clear, and a clear of an older peer as missing', () => {
    const [none, first, linked] = received([
      new PropertyClear('n', 'old'), new PropertyClear({ node: 'n', key: 'first', previous: [] }), new PropertyClear({ node: 'n', key: 'linked', previous: [event(2), event(1)] }),
    ]);
    expect(none).toBeInstanceOf(PropertyClear);
    expect(none).not.toHaveProperty('previous');
    expect(first).toMatchObject({ previous: [] });
    expect((linked as PropertyClear).previous).toEqual([event(1), event(2)]);
  });

  it('reads the largest link, and refuses a larger one before it reads its events', () => {
    const record = { lamport: 1, writerId: 'w1', patchSha: SHA, opIndex: 0 };
    const events = Array.from({ length: PREVIOUS_EVENTS_LIMIT }, (_, opIndex) => ({ ...record, opIndex }));
    for (const type of ['PropSet', 'PropertyClear']) {
      const [largest] = received([{ type, node: 'n', key: 'k', value: 1, previous: events }]);
      expect((largest as PropSet | PropertyClear).previous).toHaveLength(PREVIOUS_EVENTS_LIMIT);
      expect(() => received([{ type, node: 'n', key: 'k', value: 1, previous: [...events, null] }])).toThrow(/at most 4096 events/u);
    }
  });

  it('refuses a received link that is not an array of event records', () => {
    for (const previous of ['x', null, {}, [null], ['e'], [{ lamport: 1 }], [{ lamport: 0, writerId: 'w1', patchSha: SHA, opIndex: 0 }]]) {
      expect(() => received([{ type: 'PropSet', node: 'n', key: 'k', value: 1, previous }])).toThrow(PatchError);
      expect(() => received([{ type: 'PropertyClear', node: 'n', key: 'k', previous }])).toThrow(PatchError);
    }
  });
});
