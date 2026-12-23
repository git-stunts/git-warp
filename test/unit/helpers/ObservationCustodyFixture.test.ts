import { afterEach, describe, expect, it } from 'vitest';
import ObservationAdmitted from '../../../src/domain/services/custody/ObservationAdmitted.ts';
import ObservationCustodyFixture, { basisTree, narrowed, readBindings } from '../../helpers/ObservationCustodyFixture.ts';
import FixedObservationAttemptSource from '../../helpers/FixedObservationAttemptSource.ts';

const ATTEMPT = '6f2c40e6346110d4de22fd7fc69a8bf9';

describe('ObservationCustodyFixture', () => {
  const fixture = new ObservationCustodyFixture();
  afterEach(async () => await fixture.dispose());

  it('mints attempt ids from an injected source (#1356)', async () => {
    const path = await fixture.repository('sha1');
    const attempts = new FixedObservationAttemptSource([ATTEMPT]);
    const { service } = await fixture.open(path, { limit: 1, attempts });

    const admitted = narrowed(await service.begin(readBindings(basisTree(path, 'read'))), ObservationAdmitted);

    expect(admitted.attempt.identity.attemptId.value).toBe(ATTEMPT);
    expect(attempts.minted).toEqual([ATTEMPT]);
  });
});
