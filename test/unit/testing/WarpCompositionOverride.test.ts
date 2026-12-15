import { describe, expect, it } from 'vitest';
import { WarpAccessDenied, WarpAccessPort } from '../../../index.ts';
import * as root from '../../../index.ts';
import * as advanced from '../../../advanced.ts';
import * as charts from '../../../charts.ts';
import * as diagnostics from '../../../diagnostics.ts';
import * as testing from '../../../testing.ts';
import { overrideWarpComposition, type WarpCompositionOverrideOptions } from '../../../testing.ts';
import * as composition from '../../../src/application/WarpWriteComposition.ts';
import MintedAttemptSource from '../../../src/application/MintedAttemptSource.ts';
import WarpCompositionOverrides from '../../../src/application/WarpCompositionOverrides.ts';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationCustodyError from '../../../src/domain/errors/ObservationCustodyError.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';

class DenyAll extends WarpAccessPort {
  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('denied'));
  }
}

class NotPlain {}

const keepCustody = (custody: ObservationCustodyPort): ObservationCustodyPort => custody;

describe('the /testing composition override (#1249)', () => {
  it('is exported by /testing and by no other entry point', () => {
    expect(typeof testing.overrideWarpComposition).toBe('function');
    for (const entry of [root, advanced, charts, diagnostics]) {
      expect(Object.keys(entry)).not.toContain('overrideWarpComposition');
    }
  });

  it('is not held by the production composition module', () => {
    expect(Object.keys(composition)).not.toContain('overrideWarpComposition');
  });

  it('gives a Warp access port no overrides until a test sets them', () => {
    const overrides = WarpCompositionOverrides.for(new DenyAll());

    expect(overrides).toBeInstanceOf(WarpCompositionOverrides);
    expect(Object.isFrozen(overrides)).toBe(true);
    expect([overrides.attempts, overrides.clock, overrides.wrapCustody, overrides.random, overrides.limit, overrides.writers, overrides.sweepPage])
      .toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('records validated overrides for the access port it is given', () => {
    const access = new DenyAll();
    const clock = (): number => 7;
    const random = (length: number): Uint8Array => new Uint8Array(length).fill(0xab);

    overrideWarpComposition(access, { attempts: () => 'a'.repeat(32), clock, wrapCustody: keepCustody, random, limit: 3, writers: 2, sweepPage: 5 });
    const overrides = WarpCompositionOverrides.for(access);

    expect(overrides.attempts).toBeInstanceOf(MintedAttemptSource);
    expect(overrides.clock).toBe(clock);
    expect(overrides.wrapCustody).toBe(keepCustody);
    expect(overrides.random?.randomBytes(4)).toEqual(new Uint8Array([0xab, 0xab, 0xab, 0xab]));
    expect(Object.isFrozen(overrides.random)).toBe(true);
    expect(overrides.limit).toBe(3);
    expect(overrides.writers).toBe(2);
    expect(overrides.sweepPage).toBe(5);
    expect(Object.isFrozen(overrides)).toBe(true);
    expect(WarpCompositionOverrides.for(new DenyAll()).clock).toBeUndefined();
  });

  it('composes the directory layout from a scalar fixture capacity', () => {
    const access = new DenyAll();

    overrideWarpComposition(access, { selectionDirectoryBucketCapacity: 2, sweepPage: 5 });

    expect(WarpCompositionOverrides.for(access).selectionDirectory.bucketCapacity).toBe(2);
    expect(WarpCompositionOverrides.for(access).sweepPage).toBe(5);
    expect(WarpCompositionOverrides.for(new DenyAll()).selectionDirectory.bucketCapacity).toBe(32);
  });

  it('mints each attempt id from the text the test returns, so a package consumer needs no internal class', () => {
    const access = new DenyAll();
    const ids = ['c'.repeat(32), 'd'.repeat(32)];

    overrideWarpComposition(access, { attempts: () => ids.shift() ?? '' });
    const attempts = WarpCompositionOverrides.for(access).attempts;

    expect(attempts?.next()).toEqual(new ObservationAttemptId('c'.repeat(32)));
    expect(attempts?.next()).toEqual(new ObservationAttemptId('d'.repeat(32)));
  });

  it('fails the attempt that asks for a malformed id', () => {
    const source = new MintedAttemptSource(() => 'not-an-attempt-id');

    expect(Object.isFrozen(source)).toBe(true);
    expect(() => source.next()).toThrow(ObservationCustodyError);
  });

  it('replaces earlier overrides for the same access port', () => {
    const access = new DenyAll();

    overrideWarpComposition(access, { limit: 2 });
    overrideWarpComposition(access, {});

    expect(WarpCompositionOverrides.for(access).limit).toBeUndefined();
  });

  it('refuses an access value that is not a WarpAccessPort', () => {
    expect(() => overrideWarpComposition({} as never, {})).toThrow(expect.objectContaining({ code: 'E_WARP_COMPOSITION_ACCESS' }));
  });

  it.each<[string, WarpCompositionOverrideOptions]>([
    ['options that are not an object', null as never],
    ['options with a class prototype', new NotPlain() as never],
    ['an unknown option', { retries: 1 } as never],
    ['a clock that is not a function', { clock: 5 } as never],
    ['a custody wrapper that is not a function', { wrapCustody: 'proxy' } as never],
    ['a random source that is not a function', { random: 'entropy' } as never],
    ['an attempt source that is not a function', { attempts: { next: () => 'b'.repeat(32) } } as never],
    ['a zero limit', { limit: 0 }],
    ['a fractional limit', { limit: 1.5 }],
    ['an unsafe limit', { limit: Number.MAX_SAFE_INTEGER + 1 }],
    ['a limit that is not a number', { limit: '3' } as never],
    ['a zero writer limit', { writers: 0 }],
    ['a negative writer limit', { writers: -2 }],
    ['a fractional writer limit', { writers: 1.5 }],
    ['an unsafe writer limit', { writers: Number.MAX_SAFE_INTEGER + 1 }],
    ['a writer limit that is not a number', { writers: '2' } as never],
    ['a zero sweep page', { sweepPage: 0 }],
    ['a fractional sweep page', { sweepPage: 2.5 }],
    ['a zero directory capacity', { selectionDirectoryBucketCapacity: 0 }],
    ['a fractional directory capacity', { selectionDirectoryBucketCapacity: 1.5 }],
    ['a directory capacity above the production limit', { selectionDirectoryBucketCapacity: 33 }],
  ])('refuses %s', (_name, options) => {
    const access = new DenyAll();

    expect(() => overrideWarpComposition(access, options)).toThrow(expect.objectContaining({ code: 'E_WARP_COMPOSITION_OVERRIDES' }));
    expect(WarpCompositionOverrides.for(access).limit).toBeUndefined();
    expect(WarpCompositionOverrides.for(access).writers).toBeUndefined();
    expect(WarpCompositionOverrides.for(access).sweepPage).toBeUndefined();
  });

  it('refuses string values for numeric sweep and directory overrides', () => {
    const access = new DenyAll();

    // @ts-expect-error Intentionally pass an invalid JavaScript option.
    expect(() => overrideWarpComposition(access, { sweepPage: '2' }))
      .toThrow(expect.objectContaining({ code: 'E_WARP_COMPOSITION_OVERRIDES' }));
    // @ts-expect-error Intentionally pass an invalid JavaScript option.
    expect(() => overrideWarpComposition(access, { selectionDirectoryBucketCapacity: '2' }))
      .toThrow(expect.objectContaining({ code: 'E_WARP_COMPOSITION_OVERRIDES' }));
    expect(WarpCompositionOverrides.for(access).sweepPage).toBeUndefined();
    expect(WarpCompositionOverrides.for(access).selectionDirectory.bucketCapacity).toBe(32);
  });
});
