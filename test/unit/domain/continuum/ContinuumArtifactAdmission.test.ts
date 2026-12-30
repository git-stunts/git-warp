import { describe, expect, it } from 'vitest';

import {
  ContinuumArtifactAuthorityError,
  ContinuumArtifactDescriptor,
  ContinuumArtifactIngestionPolicy,
} from '../../../../src/continuumExports.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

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

    expect(new ContinuumArtifactIngestionPolicy().admit(descriptor)).toBe(descriptor);
  });

  it.each([
    [FIXTURE_KIND, 'generated-artifact', 'generated-fixture'],
    [FIXTURE_KIND, 'local-mirror', 'generated-fixture'],
    [FIXTURE_KIND, 'handwritten-mirror', 'generated-fixture'],
    [MANIFEST_KIND, 'generated-fixture', 'generated-artifact'],
    [MANIFEST_KIND, 'local-mirror', 'generated-artifact'],
    [MANIFEST_KIND, 'handwritten-mirror', 'generated-artifact'],
  ])('returns a refusal for kind %s with authority %s', (kind, authority, requiredAuthority) => {
    const admission = new ContinuumArtifactIngestionPolicy().admit(makeDescriptor(kind, authority));

    expect(admission).toBeInstanceOf(ContinuumArtifactAuthorityError);
    expect(admission).toBeInstanceOf(WarpError);
    // Every own field of the refusal: identity facts only, and no descriptor under any name.
    expect({ ...admission }).toEqual({
      name: 'ContinuumArtifactAuthorityError',
      code: 'E_CONTINUUM_ARTIFACT_AUTHORITY',
      context: {},
      familyId: 'receipt-family',
      artifactKind: kind,
      claimedAuthority: authority,
      requiredAuthority,
      reason: 'authority-mismatch',
    });
    expect(admission).toHaveProperty(
      'message',
      `Continuum family receipt-family artifact kind ${kind} must use authority ${requiredAuthority}, not ${authority}`,
    );
    expect(Object.isFrozen(admission)).toBe(true);
  });

  it('returns a separate refusal reason for an unrecognized artifact kind', () => {
    const descriptor = makeDescriptor('continuum.unknown.fixture', 'generated-fixture');
    const admission = new ContinuumArtifactIngestionPolicy().admit(descriptor);

    expect(admission).toBeInstanceOf(ContinuumArtifactAuthorityError);
    expect(admission).toMatchObject({ reason: 'unrecognized-artifact-kind', requiredAuthority: undefined });
  });

  it.each([
    [
      FIXTURE_KIND,
      'local-mirror',
      'Continuum family receipt-family artifact kind continuum.family.fixture must use authority generated-fixture, not local-mirror',
    ],
    [
      'continuum.unknown.fixture',
      'generated-fixture',
      'Continuum family receipt-family artifact kind continuum.unknown.fixture is not a recognized generated Continuum artifact shape',
    ],
  ])('throws the refusal that admit returned for kind %s with authority %s', (kind, authority, message) => {
    const refusal = new ContinuumArtifactAuthorityError(makeDescriptor(kind, authority), undefined);
    class RefusingPolicy extends ContinuumArtifactIngestionPolicy {
      override admit(): ContinuumArtifactAuthorityError { return refusal; }
    }
    const descriptor = makeDescriptor(kind, authority);

    for (const method of ['ingest', 'assertGeneratedAuthority'] as const) {
      expect(thrownBy(() => new RefusingPolicy()[method](descriptor))).toBe(refusal);
      expect(() => new ContinuumArtifactIngestionPolicy()[method](descriptor)).toThrow(expect.objectContaining({
        name: 'ContinuumArtifactAuthorityError', code: 'E_CONTINUUM_ARTIFACT_AUTHORITY', message,
      }));
    }
  });
});

/** Returns what `action` throws. */
function thrownBy(action: () => void): unknown {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  return thrown;
}
