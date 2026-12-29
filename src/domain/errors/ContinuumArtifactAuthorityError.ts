import type { ContinuumArtifactAuthorityValue } from '../continuum/ContinuumArtifactAuthority.ts';
import type ContinuumArtifactDescriptor from '../continuum/ContinuumArtifactDescriptor.ts';
import type { ContinuumFamilyIdValue } from '../continuum/ContinuumFamilyId.ts';
import WarpError from './WarpError.ts';

/**
 * Refusal of a Continuum artifact that would create shadow authority.
 *
 * The ingestion policy returns it as an expected outcome, and its throwing methods throw it.
 * It names what was offered and never carries the descriptor, so a refused artifact cannot be
 * used as an admitted one.
 */
export default class ContinuumArtifactAuthorityError extends WarpError {
  readonly familyId: ContinuumFamilyIdValue;
  readonly artifactKind: string;
  readonly claimedAuthority: ContinuumArtifactAuthorityValue;
  /** Authority the artifact kind requires, or undefined for an unrecognized kind. */
  readonly requiredAuthority: ContinuumArtifactAuthorityValue | undefined;
  readonly reason: 'authority-mismatch' | 'unrecognized-artifact-kind';

  constructor(
    refused: ContinuumArtifactDescriptor,
    requiredAuthority: ContinuumArtifactAuthorityValue | undefined,
  ) {
    super(describeRefusal(refused, requiredAuthority), 'E_CONTINUUM_ARTIFACT_AUTHORITY');
    this.familyId = refused.familyId.value;
    this.artifactKind = refused.artifactKind;
    this.claimedAuthority = refused.authority.value;
    this.requiredAuthority = requiredAuthority;
    this.reason = requiredAuthority === undefined ? 'unrecognized-artifact-kind' : 'authority-mismatch';
    Object.freeze(this);
  }
}

/** Names the refused artifact and the rule it breaks. */
function describeRefusal(
  refused: ContinuumArtifactDescriptor,
  requiredAuthority: ContinuumArtifactAuthorityValue | undefined,
): string {
  const subject = `Continuum family ${refused.familyId.value} artifact kind ${refused.artifactKind}`;
  return requiredAuthority === undefined
    ? `${subject} is not a recognized generated Continuum artifact shape`
    : `${subject} must use authority ${requiredAuthority}, not ${refused.authority.value}`;
}
