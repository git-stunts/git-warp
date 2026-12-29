import { describe, expect, it } from 'vitest';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import Transform from '../../../../src/domain/stream/Transform.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

async function* countTo(limit: number): AsyncGenerator<number> {
  for (let value = 1; value <= limit; value++) {
    yield value;
  }
}

function admissionError(admit: () => WarpStream<number>): WarpError {
  try {
    admit();
  } catch (error) {
    if (error instanceof WarpError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected WarpStream admission to fail');
}

describe('WarpStream source admission', () => {
  describe('constructor', () => {
    it('rejects a synchronous iterable and names the factory that accepts it', () => {
      const error = admissionError(
        // @ts-expect-error -- the declared contract admits only AsyncIterable
        () => new WarpStream([1, 2, 3]),
      );

      expect(error.code).toBe('E_INVALID_SOURCE');
      expect(error.message).toContain('must implement Symbol.asyncIterator');
      expect(error.message).toContain('WarpStream.from()');
    });

    it('iterates and composes an admitted async iterable', async () => {
      const stream = new WarpStream(countTo(3));

      const doubled = stream.pipe(new Transform<number, number>((value) => value * 2));

      expect(await doubled.collect()).toEqual([2, 4, 6]);
    });

    it('admits a source that implements both iteration protocols', async () => {
      const source = {
        [Symbol.iterator]: () => [9][Symbol.iterator](),
        [Symbol.asyncIterator]: () => countTo(2),
      };

      expect(await new WarpStream(source).collect()).toEqual([1, 2]);
      expect(await WarpStream.from(source).collect()).toEqual([1, 2]);
    });
  });

  describe('pipe()', () => {
    it('rejects a transform whose output is only synchronously iterable', () => {
      const synchronousTransform = {
        apply: (): number[] => [1],
      };

      const error = admissionError(
        // @ts-expect-error -- the declared contract returns AsyncIterable from apply()
        () => WarpStream.of(1).pipe<number>(synchronousTransform),
      );

      expect(error.code).toBe('E_INVALID_SOURCE');
    });
  });

  describe('from()', () => {
    it('composes a synchronous iterable', async () => {
      const [left, right] = WarpStream.from(new Set([1, 2])).tee();

      expect(await Promise.all([left.collect(), right.collect()])).toEqual([[1, 2], [1, 2]]);
    });

    it('admits a string as an iterable of characters', async () => {
      expect(await WarpStream.from('ab').collect()).toEqual(['a', 'b']);
    });

    it.each([
      // @ts-expect-error -- null is outside the declared contract
      { name: 'null', admit: () => WarpStream.from<number>(null) },
      // @ts-expect-error -- undefined is outside the declared contract
      { name: 'undefined', admit: () => WarpStream.from<number>(undefined) },
      // @ts-expect-error -- a plain object is outside the declared contract
      { name: 'a plain object', admit: () => WarpStream.from<number>({}) },
    ])('rejects $name with a domain diagnostic', ({ admit }) => {
      const error = admissionError(admit);

      expect(error.code).toBe('E_INVALID_SOURCE');
      expect(error.message).toContain('requires an iterable or async iterable');
    });
  });
});
