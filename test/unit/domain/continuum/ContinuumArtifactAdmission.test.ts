import { describe, expect, it } from 'vitest';

import {
  ContinuumArtifactAdmitted,
  ContinuumArtifactDescriptor,
  ContinuumArtifactIngestionPolicy,
  ContinuumArtifactRefused,
} from '../../../../src/continuumExports.ts';
import ContinuumArtifactAuthorityError from '../../../../src/domain/errors/ContinuumArtifactAuthorityError.ts';

const FIXTURE_KIND = 'continuum.family.fixture';
const MANIFEST_KIND = 'wesley.realization.manifest.v1';

/** Builds a receipt-family descriptor with one kind and authority. */
function makeDescriptor(artifactKind: string, authority: string): ContinuumArtifactDescriptor {
  return new ContinuumArtifactDescriptor({
    familyId: 'receipt-family',
    sourceSchemaPath: 'schemas/continuum-receipt-family.graphql',
    generatedBy: 'wesley compile',
    artifactKind,
    authority,
    targets: ['typescript'],
  });
}

describe('ContinuumArtifactIngestionPolicy.admit', () => {
  it.each([
    [FIXTURE_KIND, 'generated-fixture'],
    [MANIFEST_KIND, 'generated-artifact'],
  ])('admits kind %s with authority %s', (kind, authority) => {
    const descriptor = makeDescriptor(kind, authority);
    const admission = new ContinuumArtifactIngestionPolicy().admit(descriptor);

    expect(admission).toBeInstanceOf(ContinuumArtifactAdmitted);
    expect(admission.descriptor).toBe(descriptor);
    expect(Object.isFrozen(admission)).toBe(true);
  });

  it.each([
    [FIXTURE_KIND, 'generated-artifact', 'generated-fixture'],
    [FIXTURE_KIND, 'local-mirror', 'generated-fixture'],
    [FIXTURE_KIND, 'handwritten-mirror', 'generated-fixture'],
    [MANIFEST_KIND, 'generated-fixture', 'generated-artifact'],
    [MANIFEST_KIND, 'local-mirror', 'generated-artifact'],
    [MANIFEST_KIND, 'handwritten-mirror', 'generated-artifact'],
  ])('returns a refusal for kind %s with authority %s', (kind, authority, expectedAuthority) => {
    const descriptor = makeDescriptor(kind, authority);
    const admission = new ContinuumArtifactIngestionPolicy().admit(descriptor);

    expect(admission).toBeInstanceOf(ContinuumArtifactRefused);
    expect(admission).toMatchObject({ reason: 'authority-mismatch', expectedAuthority });
    expect(admission.descriptor).toBe(descriptor);
    expect(Object.isFrozen(admission)).toBe(true);
  });

  it('returns a separate refusal reason for an unrecognized artifact kind', () => {
    const descriptor = makeDescriptor('continuum.unknown.fixture', 'generated-fixture');
    const admission = new ContinuumArtifactIngestionPolicy().admit(descriptor);

    expect(admission).toBeInstanceOf(ContinuumArtifactRefused);
    expect(admission).toMatchObject({ reason: 'unrecognized-artifact-kind', expectedAuthority: undefined });
  });

  it('keeps the authority error and its diagnostics on the throwing methods', () => {
    const policy = new ContinuumArtifactIngestionPolicy();
    const mirror = makeDescriptor(FIXTURE_KIND, 'local-mirror');
    const unknownKind = makeDescriptor('continuum.unknown.fixture', 'generated-fixture');

    expect(() => policy.ingest(mirror)).toThrow(new ContinuumArtifactAuthorityError(
      'Continuum family receipt-family artifact kind continuum.family.fixture must use authority generated-fixture, not local-mirror',
    ));
    expect(() => policy.assertGeneratedAuthority(unknownKind)).toThrow(new ContinuumArtifactAuthorityError(
      'Continuum family receipt-family artifact kind continuum.unknown.fixture is not a recognized generated Continuum artifact shape',
    ));
  });
});
