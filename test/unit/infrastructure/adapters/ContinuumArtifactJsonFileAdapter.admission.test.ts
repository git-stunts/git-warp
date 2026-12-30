import { assert, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

import {
  ContinuumArtifactAuthority,
  ContinuumArtifactAuthorityError,
  ContinuumArtifactDescriptor,
  ContinuumArtifactIngestionPolicy,
  ContinuumArtifactJsonFileAdapter,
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

/** A policy double without an authority rule. */
class AdmitEverythingPolicy extends ContinuumArtifactIngestionPolicy {
  override admit(descriptor: ContinuumArtifactDescriptor): ContinuumArtifactDescriptor {
    return descriptor;
  }
}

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

    expect(admission).toBeInstanceOf(ContinuumArtifactDescriptor);
    expect(admission).toHaveProperty('artifactKind', artifactKind);
  });

  it.each([
    [fixturePath, 'generated-artifact', 'generated-fixture'],
    [fixturePath, 'local-mirror', 'generated-fixture'],
    [fixturePath, 'handwritten-mirror', 'generated-fixture'],
    [manifestPath, 'generated-fixture', 'generated-artifact'],
    [manifestPath, 'local-mirror', 'generated-artifact'],
    [manifestPath, 'handwritten-mirror', 'generated-artifact'],
  ])('returns a refusal for %s with authority %s', async (path, authority, requiredAuthority) => {
    const admission = await new ContinuumArtifactJsonFileAdapter().admitFile(path, contextFor(authority));

    expect(admission).toBeInstanceOf(ContinuumArtifactAuthorityError);
    expect(admission).toMatchObject({ reason: 'authority-mismatch', claimedAuthority: authority, requiredAuthority });
    expect(admission).not.toHaveProperty('descriptor');
  });

  it('accepts a runtime-backed authority carrier', () => {
    const context = contextFor(new ContinuumArtifactAuthority('generated-fixture'));

    expect(new ContinuumArtifactJsonFileAdapter().admitString(fixtureJson, context))
      .toBeInstanceOf(ContinuumArtifactDescriptor);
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

  it('refuses, at compile time, an unchecked outcome where a descriptor is required', () => {
    const kindOf = (descriptor: ContinuumArtifactDescriptor): string => descriptor.artifactKind;
    const admission = new ContinuumArtifactJsonFileAdapter().admitString(fixtureJson, contextFor('generated-fixture'));

    // @ts-expect-error the outcome may be a refusal, so it is not a descriptor before an instanceof check
    expect(kindOf(admission)).toBe('continuum.family.fixture');
    assert.notInstanceOf(admission, ContinuumArtifactAuthorityError, 'expected an admitted descriptor');
    expect(kindOf(admission)).toBe('continuum.family.fixture');
  });

  it.each([
    [fixturePath, 'generated-artifact', 'generated-fixture'],
    [fixturePath, 'local-mirror', 'generated-fixture'],
    [manifestPath, 'generated-fixture', 'generated-artifact'],
    [manifestPath, 'handwritten-mirror', 'generated-artifact'],
  ])('refuses %s with authority %s even when the injected policy admits it', async (path, authority, requiredAuthority) => {
    const adapter = new ContinuumArtifactJsonFileAdapter(new AdmitEverythingPolicy());
    const refusal = {
      name: 'AdapterValidationError',
      code: 'E_ADAPTER_VALIDATION',
      message: expect.stringContaining(`must use authority ${requiredAuthority}, not ${authority}`),
    };

    await expect(adapter.admitFile(path, contextFor(authority))).rejects.toMatchObject(refusal);
    await expect(adapter.loadFile(path, contextFor(authority))).rejects.toMatchObject(refusal);
  });

  it('keeps an admission from an injected policy when the authority fits the shape', async () => {
    const adapter = new ContinuumArtifactJsonFileAdapter(new AdmitEverythingPolicy());

    expect(await adapter.admitFile(manifestPath, contextFor('generated-artifact'))).toBeInstanceOf(ContinuumArtifactDescriptor);
    expect(await adapter.admitFile(fixturePath, contextFor('generated-fixture'))).toBeInstanceOf(ContinuumArtifactDescriptor);
  });
});
