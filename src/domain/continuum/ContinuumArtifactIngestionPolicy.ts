import ContinuumArtifactAuthorityError from '../errors/ContinuumArtifactAuthorityError.ts';
import type { ContinuumArtifactAuthorityValue } from './ContinuumArtifactAuthority.ts';
import type ContinuumArtifactDescriptor from './ContinuumArtifactDescriptor.ts';
import type { ContinuumFamilyIdValue } from './ContinuumFamilyId.ts';

const GENERATED_AUTHORITY_BY_KIND: ReadonlyMap<string, ContinuumArtifactAuthorityValue> = new Map([
  ['wesley.realization.manifest.v1', 'generated-artifact'],
  ['continuum.family.fixture', 'generated-fixture'],
]);

export type ContinuumArtifactRefusalReason = 'authority-mismatch' | 'unrecognized-artifact-kind';
export type ContinuumArtifactAdmission = ContinuumArtifactAdmitted | ContinuumArtifactRefused;

/** Admission outcome for a descriptor with the authority its artifact kind requires. */
export class ContinuumArtifactAdmitted {
  readonly descriptor: ContinuumArtifactDescriptor;

  constructor(descriptor: ContinuumArtifactDescriptor) {
    this.descriptor = descriptor;
    Object.freeze(this);
  }
}

/**
 * Admission outcome for a valid descriptor that the ingestion policy does not accept.
 *
 * It names what was offered and never carries the descriptor, so a refused artifact cannot
 * be used as an admitted one.
 */
export class ContinuumArtifactRefused {
  readonly familyId: ContinuumFamilyIdValue;
  readonly artifactKind: string;
  readonly claimedAuthority: ContinuumArtifactAuthorityValue;
  /** Authority the artifact kind requires, or undefined for an unrecognized kind. */
  readonly requiredAuthority: ContinuumArtifactAuthorityValue | undefined;
  readonly reason: ContinuumArtifactRefusalReason;
  readonly message: string;

  constructor(
    descriptor: ContinuumArtifactDescriptor,
    requiredAuthority: ContinuumArtifactAuthorityValue | undefined,
  ) {
    this.familyId = descriptor.familyId.value;
    this.artifactKind = descriptor.artifactKind;
    this.claimedAuthority = descriptor.authority.value;
    this.requiredAuthority = requiredAuthority;
    const subject = `Continuum family ${this.familyId} artifact kind ${this.artifactKind}`;
    if (requiredAuthority === undefined) {
      this.reason = 'unrecognized-artifact-kind';
      this.message = `${subject} is not a recognized generated Continuum artifact shape`;
    } else {
      this.reason = 'authority-mismatch';
      this.message = `${subject} must use authority ${requiredAuthority}, not ${this.claimedAuthority}`;
    }
    Object.freeze(this);
  }
}

/** Policy gate for admitting generated Continuum family artifacts. */
export default class ContinuumArtifactIngestionPolicy {
  /** Decides admission and returns an expected policy refusal as a value. */
  admit(descriptor: ContinuumArtifactDescriptor): ContinuumArtifactAdmission {
    const requiredAuthority = GENERATED_AUTHORITY_BY_KIND.get(descriptor.artifactKind);
    if (descriptor.authority.value === requiredAuthority) {
      return new ContinuumArtifactAdmitted(descriptor);
    }
    return new ContinuumArtifactRefused(descriptor, requiredAuthority);
  }

  /** Accepts generated artifacts and documented fixtures, throwing on a refusal. */
  ingest(descriptor: ContinuumArtifactDescriptor): ContinuumArtifactDescriptor {
    this.assertGeneratedAuthority(descriptor);
    return descriptor;
  }

  /** Throws for descriptors whose authority would make local mirrors canonical. */
  assertGeneratedAuthority(descriptor: ContinuumArtifactDescriptor): void {
    const admission = this.admit(descriptor);
    if (admission instanceof ContinuumArtifactRefused) {
      throw new ContinuumArtifactAuthorityError(admission.message);
    }
  }
}
