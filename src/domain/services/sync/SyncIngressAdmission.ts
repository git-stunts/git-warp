/**
 * SyncIngressAdmission — reads the patches of a received sync response and
 * runs owned-reference admission on them.
 *
 * Every received patch is read the same way, whether the response is then
 * reduced into cached state or only accepted: structure (`normalizePatch`),
 * then op types (`SchemaUnsupportedError`), then op hydration and fields
 * (`PatchError`), then the schema version. A sync that accepts a response
 * without reducing it (no cached state, `materialize: false`) runs the same
 * read and the same admission first (#819, Baker Street F-15), so it never
 * reports a refused response as applied.
 *
 * @module domain/services/sync/SyncIngressAdmission
 */

import { assertOpsCompatible, EDGE_PROPERTY_PATCH_SCHEMA_VERSION } from '../codec/WarpMessageCodec.ts';
import { isKnownRawOp } from '../JoinReducer.ts';
import requireAddDotOwnership from '../requireAddDotOwnership.ts';
import SchemaUnsupportedError from '../../errors/SchemaUnsupportedError.ts';
import PatchError from '../../errors/PatchError.ts';
import type Patch from '../../types/Patch.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';
import { normalizePatch, type DecodedPatch } from './syncPatchLoader.ts';
import hydrateSyncIngressPatch from './SyncIngressOps.ts';

/** One patch as it arrived in a sync response. */
type ReceivedPatch = {
  readonly writerId: string;
  readonly sha: string;
  readonly patch: DecodedPatch;
};

function requireEnvelopeWriter(patch: Patch, received: ReceivedPatch): void {
  if (patch.writer !== received.writerId) {
    throw new PatchError('A sync patch and its envelope must name the same writer', {
      code: 'E_PATCH_WRITER_MISMATCH',
      context: { patchSha: received.sha, patchWriter: patch.writer, writer: received.writerId },
    });
  }
}

/** Validates one received patch and returns it with runtime op classes; its ops stay as the peer sent them. */
export function readSyncIngressPatch(received: ReceivedPatch): Patch {
  const wirePatch = normalizePatch(received.patch);
  // Accept only the wire op types (B106 / C2 fix). Canonical-only types (NodePropSet,
  // EdgePropSet) must never appear on the wire before ADR 2 capability cutover; fail closed.
  for (const op of wirePatch.ops) {
    if (!isKnownRawOp(op)) {
      throw new SchemaUnsupportedError(
        `Patch ${received.sha} contains unknown op type: ${op.type}`, // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
      );
    }
  }
  // Hydrate only after the op-type guard, so a malformed op cannot hide that refusal.
  const patch = hydrateSyncIngressPatch(wirePatch);
  assertOpsCompatible(patch.ops, EDGE_PROPERTY_PATCH_SCHEMA_VERSION);
  requireEnvelopeWriter(patch, received);
  requireAddDotOwnership(patch);
  return patch;
}

/**
 * Throws the typed admission error (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`)
 * when the admission step refuses any received patch. The step runs under
 * `admission`, the host policy (#1313). Nothing is accepted from a refused
 * response: one refused patch refuses the whole response.
 */
export function requireAdmittedSyncPatches(
  patches: ReadonlyArray<ReceivedPatch>,
  admission: ReferenceAdmissionPolicy,
): void {
  const step = ReferenceAdmissionStep.under(admission);
  for (const received of patches) {
    step.admitPatch(readSyncIngressPatch(received), received.sha);
  }
}
