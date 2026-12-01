import { describe, expect, it } from 'vitest';
import { WarpAccessDenied, WarpAccessPort } from '../../../index.ts';
import * as root from '../../../index.ts';
import * as advanced from '../../../advanced.ts';
import * as charts from '../../../charts.ts';
import * as diagnostics from '../../../diagnostics.ts';
import * as testing from '../../../testing.ts';
import { overrideWarpComposition, type WarpCompositionOverrideOptions } from '../../../testing.ts';
import * as composition from '../../../src/application/WarpWriteComposition.ts';
import WarpCompositionOverrides from '../../../src/application/WarpCompositionOverrides.ts';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationAttemptSourcePort from '../../../src/ports/ObservationAttemptSourcePort.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import { AttemptsFrom } from '../../helpers/WarpWriteFixture.ts';

class DenyAll extends WarpAccessPort {
  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('denied'));
  }
}

class FixedAttempts extends ObservationAttemptSourcePort {
  override next(): ObservationAttemptId {
    return new ObservationAttemptId('a'.repeat(32));
  }
}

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
    expect([overrides.attempts, overrides.clock, overrides.wrapCustody, overrides.limit]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('records validated overrides for the access port it is given', () => {
    const access = new DenyAll();
    const attempts = new FixedAttempts();
    const clock = (): number => 7;

    overrideWarpComposition(access, { attempts, clock, wrapCustody: keepCustody, limit: 3 });
    const overrides = WarpCompositionOverrides.for(access);

    expect(overrides.attempts).toBe(attempts);
    expect(overrides.clock).toBe(clock);
    expect(overrides.wrapCustody).toBe(keepCustody);
    expect(overrides.limit).toBe(3);
    expect(Object.isFrozen(overrides)).toBe(true);
    expect(WarpCompositionOverrides.for(new DenyAll()).clock).toBeUndefined();
  });

  it('accepts the fixture attempt source, which mints each id on demand', () => {
    const access = new DenyAll();
    const minted = new ObservationAttemptId('c'.repeat(32));

    overrideWarpComposition(access, { attempts: new AttemptsFrom(() => minted) });

    expect(WarpCompositionOverrides.for(access).attempts?.next()).toBe(minted);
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
    ['options with a class prototype', new FixedAttempts() as never],
    ['an unknown option', { retries: 1 } as never],
    ['a clock that is not a function', { clock: 5 } as never],
    ['a custody wrapper that is not a function', { wrapCustody: 'proxy' } as never],
    ['an attempt source that is not an ObservationAttemptSourcePort', { attempts: { next: () => new ObservationAttemptId('b'.repeat(32)) } } as never],
    ['a zero limit', { limit: 0 }],
    ['a fractional limit', { limit: 1.5 }],
    ['an unsafe limit', { limit: Number.MAX_SAFE_INTEGER + 1 }],
    ['a limit that is not a number', { limit: '3' } as never],
  ])('refuses %s', (_name, options) => {
    const access = new DenyAll();

    expect(() => overrideWarpComposition(access, options)).toThrow(expect.objectContaining({ code: 'E_WARP_COMPOSITION_OVERRIDES' }));
    expect(WarpCompositionOverrides.for(access).limit).toBeUndefined();
  });
});
