import { afterEach, describe, expect, it } from 'vitest';
import { GitStorage, Warp, WarpAddress } from '../../../index.ts';
import { overrideWarpComposition } from '../../../testing.ts';
import EntropyError from '../../../src/domain/errors/EntropyError.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import NodeIdMint, { NODE_ID_ENTROPY_BYTES } from '../../../src/domain/services/NodeIdMint.ts';
import type RandomPort from '../../../src/ports/RandomPort.ts';
import SeededRandomPort from '../../helpers/SeededRandomPort.ts';
import SequenceRandomPort from '../../helpers/SequenceRandomPort.ts';
import { TestAccess, disposeWarpFixtures, open, repository } from '../../helpers/WarpWriteFixture.ts';

const HEX_128_PATTERN = /^[0-9a-f]{32}$/u;
const PREFIXED_TASK_PATTERN = /^task:[0-9a-f]{32}$/u;

afterEach(async () => {
  await disposeWarpFixtures();
});

describe('NodeIdMint domain service (#1450)', () => {
  it('mints exact 128-bit lowercase hex tokens from a SequenceRandomPort with and without prefix', () => {
    const sequence = new SequenceRandomPort(0);
    const mint = new NodeIdMint(sequence);

    expect(Object.isFrozen(mint)).toBe(true);
    expect(NODE_ID_ENTROPY_BYTES).toBe(16);
    expect(mint.mint('task')).toBe('task:000102030405060708090a0b0c0d0e0f');
    expect(mint.mint()).toBe('101112131415161718191a1b1c1d1e1f');
    expect(mint.mint('task')).toBe('task:202122232425262728292a2b2c2d2e2f');
    expect(sequence.requests).toEqual([16, 16, 16]);
  });

  it('produces identical sequences across runs for the same SeededRandomPort', () => {
    const first = new NodeIdMint(new SeededRandomPort(1337));
    const second = new NodeIdMint(new SeededRandomPort(1337));

    const firstBatch = [first.mint('task'), first.mint(), first.mint('pr'), first.mint('team/item')];
    const secondBatch = [second.mint('task'), second.mint(), second.mint('pr'), second.mint('team/item')];

    expect(firstBatch).toEqual(secondBatch);
    expect(firstBatch[0]).toMatch(PREFIXED_TASK_PATTERN);
    expect(firstBatch[1]).toMatch(HEX_128_PATTERN);
  });

  it.each([
    'task',
    'pr',
    'team/task',
    'v1.2_item-a',
    'task]1',
    '@scope/item',
    'tâche',
    'タスク',
  ])('accepts valid ASCII and printable non-ASCII prefix %j', (prefix) => {
    const sequence = new SequenceRandomPort(0);
    const mint = new NodeIdMint(sequence);

    expect(mint.mint(prefix)).toBe(`${prefix}:000102030405060708090a0b0c0d0e0f`);
    expect(sequence.requests).toEqual([16]);
  });

  it.each<[string, string]>([
    ['empty string', ''],
    ['lone UTF-16 surrogate', '\uD800'],
    ['colon delimiter alone', ':'],
    ['prefix containing colon', 'task:sub'],
    ['leading space', ' task'],
    ['trailing space', 'task '],
    ['internal space', 'my task'],
    ['horizontal tab', 'task\t1'],
    ['line feed', 'task\n1'],
    ['carriage return', 'task\r1'],
    ['Unicode NBSP whitespace', 'task\u00a0id'],
    ['Unicode ideographic space', 'task\u3000id'],
    ['ASCII NUL control char', 'task\x00'],
    ['ASCII SOH control char', '\x01task'],
    ['ASCII US control char', 'task\x1f'],
    ['ASCII DEL control char', 'task\x7f'],
    ['Unicode C1 control U+0080', 'task\u0080'],
    ['Unicode C1 NEL U+0085', 'task\u0085'],
    ['Unicode C1 control U+009F', 'task\u009f'],
    ['Git ref forbidden tilde', 'task~1'],
    ['Git ref forbidden caret', 'task^1'],
    ['Git ref forbidden question mark', 'task?1'],
    ['Git ref forbidden asterisk', 'task*1'],
    ['Git ref forbidden open bracket', 'task[1'],
    ['Git ref forbidden backslash', 'task\\1'],
    ['Git ref forbidden dot-dot', 'task..1'],
    ['Git ref forbidden reflog syntax', 'task@{1'],
    ['Git ref forbidden double slash', 'team//task'],
    ['single at-sign', '@'],
    ['leading dot', '.task'],
    ['trailing dot', 'task.'],
    ['nested leading dot segment', 'team/.task'],
    ['leading slash', '/task'],
    ['trailing slash', 'task/'],
    ['trailing .lock suffix', 'task.lock'],
    ['intermediate .lock segment', 'team.lock/task'],
  ])('rejects invalid prefix (%s) with E_WARP_ID_PREFIX without drawing entropy', (_label, prefix) => {
    const sequence = new SequenceRandomPort(0);
    const mint = new NodeIdMint(sequence);

    expect(() => mint.mint(prefix)).toThrow(WarpError);
    expect(() => mint.mint(prefix)).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    expect(sequence.requests).toEqual([]);
  });

  it('rejects non-string prefixes at runtime with E_WARP_ID_PREFIX without drawing entropy', () => {
    const sequence = new SequenceRandomPort(0);
    const mint = new NodeIdMint(sequence);

    // @ts-expect-error Intentionally pass a non-string prefix from JS.
    expect(() => mint.mint(null)).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    // @ts-expect-error Intentionally pass a numeric prefix from JS.
    expect(() => mint.mint(42)).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    expect(sequence.requests).toEqual([]);
  });

  it('throws typed E_WARP_ID_RANDOM before minting when RandomPort is missing or invalid', () => {
    // @ts-expect-error Intentionally omit RandomPort.
    expect(() => new NodeIdMint(undefined)).toThrow(expect.objectContaining({ code: 'E_WARP_ID_RANDOM' }));
    // @ts-expect-error Intentionally pass null RandomPort.
    expect(() => new NodeIdMint(null)).toThrow(expect.objectContaining({ code: 'E_WARP_ID_RANDOM' }));
    // @ts-expect-error Intentionally pass empty object without randomBytes.
    expect(() => new NodeIdMint({})).toThrow(expect.objectContaining({ code: 'E_WARP_ID_RANDOM' }));
    // @ts-expect-error Intentionally pass object with non-function randomBytes.
    expect(() => new NodeIdMint({ randomBytes: 'not-a-function' })).toThrow(
      expect.objectContaining({ code: 'E_WARP_ID_RANDOM' }),
    );
  });

  it('fails closed when RandomPort returns the wrong number of bytes', () => {
    const shortPort: RandomPort = {
      randomBytes: () => new Uint8Array(8),
    };
    const mint = new NodeIdMint(shortPort);

    expect(() => mint.mint('task')).toThrow(EntropyError);
    expect(() => mint.mint('task')).toThrow(expect.objectContaining({ code: 'E_ENTROPY_WRONG_LENGTH' }));
  });
});

describe('Warp.prototype.id() (#1450)', () => {
  it('mints prefixed and unprefixed identifiers via the injected RandomPort override', async () => {
    const sequence = new SequenceRandomPort(0);
    const access = new TestAccess();
    overrideWarpComposition(access, { random: (length) => sequence.randomBytes(length) });

    const path = await repository();
    const warp = await Warp.open(WarpAddress.of(GitStorage.at(path), 'todos'), access);
    try {
      expect(warp.id('task')).toBe('task:000102030405060708090a0b0c0d0e0f');
      expect(warp.id()).toBe('101112131415161718191a1b1c1d1e1f');
      expect(sequence.requests).toEqual([16, 16]);
    } finally {
      await warp.close();
    }
  });

  it('is deterministic across Warp instances given the same SeededRandomPort', async () => {
    const path = await repository();
    const firstPort = new SeededRandomPort(42);
    const secondPort = new SeededRandomPort(42);
    const directMint = new NodeIdMint(new SeededRandomPort(42));

    const first = await open(path, { random: (length) => firstPort.randomBytes(length) });
    const second = await open(path, { random: (length) => secondPort.randomBytes(length) });

    const firstIds = [first.id('task'), first.id(), first.id('tâche')];
    const secondIds = [second.id('task'), second.id(), second.id('tâche')];
    const expectedIds = [directMint.mint('task'), directMint.mint(), directMint.mint('tâche')];

    expect(firstIds).toEqual(expectedIds);
    expect(secondIds).toEqual(expectedIds);
  });

  it('rejects invalid prefixes on Warp.id() with E_WARP_ID_PREFIX', async () => {
    const sequence = new SequenceRandomPort(0);
    const warp = await open(await repository(), { random: (length) => sequence.randomBytes(length) });

    expect(() => warp.id('')).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    expect(() => warp.id('bad:prefix')).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    expect(() => warp.id('bad~prefix')).toThrow(expect.objectContaining({ code: 'E_WARP_ID_PREFIX' }));
    expect(sequence.requests).toEqual([]);
  });

  it('rejects calls after Warp.close() with E_WARP_CLOSED without drawing entropy', async () => {
    const sequence = new SequenceRandomPort(0);
    const warp = await open(await repository(), { random: (length) => sequence.randomBytes(length) });
    await warp.close();

    expect(() => warp.id()).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
    expect(() => warp.id('task')).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
    expect(sequence.requests).toEqual([]);
  });

  it('mints 10,000 collision-free 128-bit identifiers from the default RandomPort', async () => {
    const warp = await open(await repository());
    const unprefixed = warp.id();
    expect(unprefixed).toMatch(HEX_128_PATTERN);
    expect(unprefixed.startsWith(':')).toBe(false);

    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const id = warp.id('task');
      expect(id).toMatch(PREFIXED_TASK_PATTERN);
      seen.add(id);
    }
    expect(seen.size).toBe(10_000);
  });
});
