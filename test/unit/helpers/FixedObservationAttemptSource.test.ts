import { describe, expect, it } from 'vitest';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import FixedObservationAttemptSource from '../../helpers/FixedObservationAttemptSource.ts';

const FIRST = '6f2c40e6346110d4de22fd7fc69a8bf9';
const SECOND = 'e6c3652d3376b1592a325a717b43db35';

describe('FixedObservationAttemptSource', () => {
  it('mints the given ids in order and records each one', () => {
    const source = new FixedObservationAttemptSource([FIRST, SECOND]);

    expect(source.minted).toEqual([]);
    expect(source.next()).toEqual(new ObservationAttemptId(FIRST));
    expect(source.next()).toEqual(new ObservationAttemptId(SECOND));
    expect(source.minted).toEqual([FIRST, SECOND]);
  });

  it('refuses to mint past its last id', () => {
    const source = new FixedObservationAttemptSource([FIRST]);
    source.next();

    expect(() => source.next()).toThrow(new RangeError('The fixed attempt source has no id left after 1'));
  });

  it('does not let a caller change its list of ids', () => {
    const ids = [FIRST];
    const source = new FixedObservationAttemptSource(ids);
    ids.push(SECOND);
    source.next();

    expect(() => source.next()).toThrow(RangeError);
  });
});
