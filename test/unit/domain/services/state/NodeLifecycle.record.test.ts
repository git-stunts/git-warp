import { expect, it } from 'vitest';
import { NodeLifecycleRecord } from '../../../../../src/domain/artifacts/NodeLifecycleRecord.ts';
import NodeLiveDots, { NODE_LIVE_DOT_LIMIT } from '../../../../../src/domain/artifacts/NodeLiveDots.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';

const clear = new EventId(2, 'A', 'abcdef01', 0);
const fields = { nodeId: 'n', birth: null, clear, pendingRemoves: [], registers: [], tombstonedDots: [], liveDots: null };
const unconstructed = { lamport: 1, writerId: 'A', patchSha: 'abcdef01', opIndex: 0 };

it('accepts a clear without a birth and rejects pending removals in current records', () => {
  expect(new NodeLifecycleRecord(fields).clear).toBe(clear);
  expect(() => new NodeLifecycleRecord({ ...fields, pendingRemoves: [clear] })).toThrow(/must be empty/u);
});

it('validates node IDs, constructed events and register ordering at the boundary', () => {
  expect(() => new NodeLifecycleRecord({ ...fields, nodeId: '' })).toThrow(/nodeId/u);
  expect(() => new NodeLifecycleRecord({ ...fields, birth: unconstructed })).toThrow(/EventId/u);
  expect(() => new NodeLifecycleRecord({ ...fields, registers: [['k', unconstructed]] })).toThrow(/EventIds/u);
  expect(() => new NodeLifecycleRecord({ ...fields, registers: [['', clear]] })).toThrow(/register keys/u);
  expect(() => new NodeLifecycleRecord({ ...fields, registers: [['k', clear], ['k', clear]] })).toThrow(/unique/u);
});

it('returns register evidence or null without inventing missing events', () => {
  const record = new NodeLifecycleRecord({ ...fields, registers: [['k', clear]] });
  expect(record.registerEvent('k')).toBe(clear);
  expect(record.registerEvent('missing')).toBeNull();
});

it('keeps validated register evidence intact when a caller mutates the exposed map', () => {
  const record = new NodeLifecycleRecord({ ...fields, registers: [['k', clear]] });
  const exposed = record.registers;
  if (exposed instanceof Map) exposed.clear();
  expect(record.registerEvent('k')).toBe(clear);
  expect([...record.registers]).toEqual([['k', clear]]);
});

it('keeps the tombstoned dots that the node entry holds, as strictly ascending encoded dots', () => {
  expect(new NodeLifecycleRecord({ ...fields, tombstonedDots: ['A:1', 'A:2', 'B:1'] }).tombstonedDots)
    .toEqual(['A:1', 'A:2', 'B:1']);
  expect(() => new NodeLifecycleRecord({ ...fields, tombstonedDots: ['B:1', 'A:1'] })).toThrow(/ascending/u);
  expect(() => new NodeLifecycleRecord({ ...fields, tombstonedDots: ['A:1', 'A:1'] })).toThrow(/ascending/u);
  expect(() => new NodeLifecycleRecord({ ...fields, tombstonedDots: ['not-a-dot'] }))
    .toThrow(expect.objectContaining({ code: expect.stringMatching(/^E_/u) }));
});

it('refuses a live dot that the record also lists as tombstoned', () => {
  const liveDots = NodeLiveDots.of(['A:2']);
  expect(new NodeLifecycleRecord({ ...fields, tombstonedDots: ['A:1'], liveDots }).liveDots).toBe(liveDots);
  expect(() => new NodeLifecycleRecord({ ...fields, tombstonedDots: ['A:2'], liveDots })).toThrow(/tombstoned/u);
});

it('stores the live dots of a node up to the limit, and says when it leaves some out (#1648)', () => {
  const dots = (count: number): string[] => Array.from({ length: count }, (_, index) => `A:${String(index + 10)}`);
  const full = NodeLiveDots.of(dots(NODE_LIVE_DOT_LIMIT).reverse());
  const over = NodeLiveDots.of(dots(NODE_LIVE_DOT_LIMIT + 1));

  expect(full).toMatchObject({ dots: dots(NODE_LIVE_DOT_LIMIT), complete: true });
  expect(over).toMatchObject({ dots: dots(NODE_LIVE_DOT_LIMIT), complete: false });
  expect([full, over].map((stored) => stored.survives(new Set(dots(1))))).toEqual([true, true]);
  expect([full, over].map((stored) => stored.survives(new Set(dots(NODE_LIVE_DOT_LIMIT))))).toEqual([false, 'undecided']);
});

it('refuses live dots that are not canonical', () => {
  for (const bad of [['A:2', 'A:1'], ['A:1', 'A:1'], ['not-a-dot']]) {
    expect(() => new NodeLiveDots({ dots: bad, complete: true })).toThrow();
  }
  expect(() => new NodeLiveDots({ dots: ['A:1'], complete: false })).toThrow(/left out/u);
  expect(() => new NodeLiveDots({ dots: Array.from({ length: 17 }, (_, index) => `A:${String(index + 10)}`), complete: true })).toThrow(/at most 16/u);
});

it('refuses live dots that are not a NodeLiveDots', () => {
  const lookAlike = { dots: ['A:2'], complete: true };
  const construct = () => Reflect.construct(NodeLifecycleRecord, [{ ...fields, liveDots: lookAlike }]);

  expect(construct).toThrow(/liveDots must be a NodeLiveDots or null/u);
});
