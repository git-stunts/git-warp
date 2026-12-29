import ContinuumArtifactAuthorityError from '../errors/ContinuumArtifactAuthorityError.ts';
import type { ContinuumArtifactAuthorityValue } from './ContinuumArtifactAuthority.ts';
import type ContinuumArtifactDescriptor from './ContinuumArtifactDescriptor.ts';

const GENERATED_AUTHORITY_BY_KIND: ReadonlyMap<string, ContinuumArtifactAuthorityValue> = new Map([
  ['wesley.realization.manifest.v1', 'generated-artifact'],
  ['continuum.family.fixture', 'generated-fixture'],
]);

/** Policy gate for admitting generated Continuum family artifacts. */
export default class ContinuumArtifactIngestionPolicy {
  /** Returns the admitted descriptor, or the refusal as a value. */
  admit(descriptor: ContinuumArtifactDescriptor): ContinuumArtifactDescriptor | ContinuumArtifactAuthorityError {
    const requiredAuthority = GENERATED_AUTHORITY_BY_KIND.get(descriptor.artifactKind);
    if (descriptor.authority.value === requiredAuthority) {
      return descriptor;
    }
    return new ContinuumArtifactAuthorityError(descriptor, requiredAuthority);
  }

  /** Accepts generated artifacts and documented fixtures, throwing on a refusal. */
  ingest(descriptor: ContinuumArtifactDescriptor): ContinuumArtifactDescriptor {
    this.assertGeneratedAuthority(descriptor);
    return descriptor;
  }

  /** Throws for descriptors whose authority would make local mirrors canonical. */
  assertGeneratedAuthority(descriptor: ContinuumArtifactDescriptor): void {
    const admission = this.admit(descriptor);
    if (admission instanceof ContinuumArtifactAuthorityError) {
      throw admission;
    }
  }
}
