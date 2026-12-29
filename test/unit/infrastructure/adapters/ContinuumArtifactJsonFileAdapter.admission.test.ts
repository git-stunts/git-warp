import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

import {
  ContinuumArtifactAdmitted,
  ContinuumArtifactAuthority,
  ContinuumArtifactJsonFileAdapter,
  ContinuumArtifactRefused,
  type ContinuumArtifactJsonLoadContext,
} from '../../../../src/continuumExports.ts';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';

const fixturePath = fileURLToPath(
  new URL('../../../fixtures/continuum/receipt-family-generated-artifact.json', import.meta.url),
);
const manifestPath = fileURLToPath(
  new URL('../../../fixtures/continuum/receipt-family-wesley-realization-manifest.json', import.meta.url),
);
const fixtureJson = '{"objectTypes":["Receipt"],"ops":[{"name":"receipts","resultType":"Receipt"}]}';

/** Builds a receipt-family load context for one authority. */
function contextFor(authority: string | ContinuumArtifactAuthority): ContinuumArtifactJsonLoadContext {
  return { familyId: 'receipt-family', authority, sourceSchemaPath: 'schemas/continuum-receipt-family.graphql' };
}

describe('ContinuumArtifactJsonFileAdapter admission', () => {
  it.each([
    [fixturePath, 'generated-fixture', 'continuum.family.fixture'],
    [manifestPath, 'generated-artifact', 'wesley.realization.manifest.v1'],
  ])('admits %s with authority %s', async (path, authority, artifactKind) => {
    const admission = await new ContinuumArtifactJsonFileAdapter().admitFile(path, contextFor(authority));

    expect(admission).toBeInstanceOf(ContinuumArtifactAdmitted);
    expect(admission.descriptor.artifactKind).toBe(artifactKind);
  });

  it.each([
    [fixturePath, 'generated-artifact', 'generated-fixture'],
    [fixturePath, 'local-mirror', 'generated-fixture'],
    [fixturePath, 'handwritten-mirror', 'generated-fixture'],
    [manifestPath, 'generated-fixture', 'generated-artifact'],
    [manifestPath, 'local-mirror', 'generated-artifact'],
    [manifestPath, 'handwritten-mirror', 'generated-artifact'],
  ])('returns a refusal for %s with authority %s', async (path, authority, expectedAuthority) => {
    const admission = await new ContinuumArtifactJsonFileAdapter().admitFile(path, contextFor(authority));

    expect(admission).toBeInstanceOf(ContinuumArtifactRefused);
    expect(admission).toMatchObject({ reason: 'authority-mismatch', expectedAuthority });
  });

  it('accepts a runtime-backed authority carrier', () => {
    const context = contextFor(new ContinuumArtifactAuthority('generated-fixture'));

    expect(new ContinuumArtifactJsonFileAdapter().admitString(fixtureJson, context))
      .toBeInstanceOf(ContinuumArtifactAdmitted);
  });

  it('throws a validation error, not a refusal, for invalid input', () => {
    const adapter = new ContinuumArtifactJsonFileAdapter();

    expect(() => adapter.admitString('{ "objectTypes": [', contextFor('generated-fixture')))
      .toThrow(AdapterValidationError);
    expect(() => adapter.admitString('{"objectTypes":["Receipt"],"ops":[]}', contextFor('local-mirror')))
      .toThrow(AdapterValidationError);
    expect(() => adapter.admitString(fixtureJson, contextFor('unknown-authority')))
      .toThrow(AdapterValidationError);
    expect(() => Reflect.apply(adapter.admitString, adapter, [fixtureJson, { ...contextFor(''), authority: 7 }]))
      .toThrow(AdapterValidationError);
  });

  it('propagates storage failures unchanged', async () => {
    await expect(new ContinuumArtifactJsonFileAdapter().admitFile(
      `${fixturePath}.missing`,
      contextFor('local-mirror'),
    )).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the validation error on the throwing load methods', () => {
    expect(() => new ContinuumArtifactJsonFileAdapter().loadString(fixtureJson, contextFor('local-mirror')))
      .toThrow(new AdapterValidationError(
        'Continuum family receipt-family artifact kind continuum.family.fixture must use authority generated-fixture, not local-mirror',
      ));
  });
});
