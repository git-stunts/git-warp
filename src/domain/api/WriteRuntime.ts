import { isCanonicalIntentDescriptor, type CanonicalIntentDescriptor } from './CanonicalIntentDescriptor.ts';
import { isContentIntentDescriptor, type default as Intent } from './Intent.ts';
import type { default as WarpWorldline, WarpWorldlinePatchBuild } from '../WarpWorldline.ts';
import WarpError from '../errors/WarpError.ts';
import WriterError from '../errors/WriterError.ts';
import PatchError from '../errors/PatchError.ts';
import MessageCodecError from '../errors/MessageCodecError.ts';
import CrdtError from '../errors/CrdtError.ts';
import SyncError from '../errors/SyncError.ts';
import AdmissionObstructionReason from '../admission/AdmissionObstructionReason.ts';
import AdmissionRetryDisposition from '../admission/AdmissionRetryDisposition.ts';
import {
  readPatchBuilderCausalBasis,
  type PatchBuilderCausalBasis,
} from '../services/admission/PatchBuilderCausalBasis.ts';
import type { ApiRuntimeContext } from './ApiRuntimeContext.ts';
import { projectAdmissionOutcome } from './AdmissionOutcomeRuntime.ts';
import type Evidence from './Evidence.ts';
import { createWriteEvidence, createWriteRecoveryEvidence } from './EvidenceRuntime.ts';
import IntentSequence, { type WriteIntentInput } from './IntentSequence.ts';
import { applyIntentSequenceToPatch } from './IntentSequenceRuntime.ts';
import {
  inspectPublishedIntentSequence,
  type PublishedEntityCoordinate,
} from './PublishedIntentSequence.ts';
import type { RepairHint } from './ReceiptSupport.ts';
import TimelineWriteReceipt from './TimelineWriteReceipt.ts';
import type { PatchCommitResult } from '../types/PatchCommitResult.ts';
import type AdmissionEvaluation from '../admission/AdmissionEvaluation.ts';
import type EntityOccurrence from './EntityOccurrence.ts';
import { createEntityOccurrence } from './EntityOccurrenceRuntime.ts';
import { isReferenceIntentDescriptor } from './ReferenceIntentDescriptor.ts';
import { referenceWriteTargets } from './ReferenceIntentRuntime.ts';
import { EventId } from '../utils/EventId.ts';
import {
  createDerivedWriteAdmission,
  createObstructedWriteAdmission,
  prepareWriteAdmission,
  type WriteObstruction,
} from './WriteAdmissionRuntime.ts';

type IntentCommit = (build: WarpWorldlinePatchBuild) => Promise<PatchCommitResult>;

type IntentWriteRequestFields = {
  readonly runtime: WarpWorldline;
  readonly context: ApiRuntimeContext;
  readonly intent: WriteIntentInput;
  readonly commit: IntentCommit;
};

type IntentWriteFields = Omit<IntentWriteRequestFields, 'intent'> & {
  readonly sequence: IntentSequence;
};

type PublishedWriteFields = Omit<IntentWriteFields, 'commit'> & {
  readonly publication: PatchCommitResult;
  readonly recoveryEvidence: Evidence;
};

export type OperationalWriteFailure = WriteObstruction & {
  readonly repairHints: readonly RepairHint[];
};

type WriteAttempt = {
  basis?: PatchBuilderCausalBasis;
  evaluation?: AdmissionEvaluation;
  publishedEntities?: readonly PublishedEntityCoordinate[];
};

type PreparedWriteAttempt = Readonly<{
  readonly basis: PatchBuilderCausalBasis;
  readonly evaluation: AdmissionEvaluation;
}>;

type PublishedWriteAttempt = PreparedWriteAttempt & Readonly<{
  readonly publishedEntities: readonly PublishedEntityCoordinate[];
}>;

type FailedWriteFields = {
  readonly write: IntentWriteFields;
  readonly attempt: WriteAttempt;
  readonly recoveryEvidence: Evidence;
  readonly error: WarpError;
};

type ObstructionReceiptFields = Omit<FailedWriteFields, 'attempt' | 'error'> & {
  readonly prepared: PreparedWriteAttempt;
  readonly obstruction: OperationalWriteFailure;
};

const MATERIALIZE_HINT = Object.freeze([
  Object.freeze({
    code: 'materialize_write_basis',
    message: 'Retry with a supported bounded write basis; requests exceeding its profile are refused.',
  }),
]);
export async function executeIntentWrite(
  request: IntentWriteRequestFields,
): Promise<TimelineWriteReceipt<WriteIntentInput>> {
  const fields = normalizeIntentWrite(request);
  const { runtime, context, sequence } = fields;
  const recoveryEvidence = await createWriteRecoveryEvidence(runtime, context);
  const attempt: WriteAttempt = {};
  let publication: PatchCommitResult;
  try {
    publication = await publishIntentWrite(fields, attempt);
  } catch (error) {
    if (!(error instanceof WarpError)) {
      throw error;
    }
    return await obstructedWriteReceipt({ write: fields, attempt, recoveryEvidence, error });
  }
  const prepared = requirePublishedWriteAttempt(attempt, missingPublishedBasisError());
  return await derivedWriteReceipt({
    runtime,
    context,
    sequence,
    publication,
    recoveryEvidence,
    ...prepared,
  });
}

function normalizeIntentWrite(request: IntentWriteRequestFields): IntentWriteFields {
  return Object.freeze({
    runtime: request.runtime,
    context: request.context,
    commit: request.commit,
    sequence: IntentSequence.from(request.intent),
  });
}

async function publishIntentWrite(
  fields: IntentWriteFields,
  attempt: WriteAttempt
): Promise<PatchCommitResult> {
  return await fields.commit(async (patch) => {
    try {
      await patch.prepareWriteBasis(fields.sequence.intents.flatMap(writeOwnerTargets));
    } finally {
      attempt.basis = readPatchBuilderCausalBasis(patch);
      attempt.evaluation = await prepareWriteAdmission({ ...fields, basis: attempt.basis });
    }
    const spans = applyIntentSequenceToPatch(fields.sequence, patch, fields.context.content);
    attempt.publishedEntities = inspectPublishedIntentSequence(fields.sequence, patch.build(), spans);
  });
}

async function obstructedWriteReceipt(
  fields: FailedWriteFields,
): Promise<TimelineWriteReceipt<WriteIntentInput>> {
  const { write, attempt, recoveryEvidence, error } = fields;
  const failure = operationalWriteFailure(error);
  if (failure === null) {
    throw error;
  }
  const prepared = requirePreparedWriteAttempt(attempt, error);
  return await createObstructionReceipt({
    write,
    prepared,
    recoveryEvidence,
    obstruction: failure,
  });
}

async function createObstructionReceipt(
  fields: ObstructionReceiptFields,
): Promise<TimelineWriteReceipt<WriteIntentInput>> {
  const { write, prepared, recoveryEvidence, obstruction } = fields;
  const { runtime, context, sequence } = write;
  return new TimelineWriteReceipt({
    lane: runtime.worldlineName,
    writer: runtime.writerId,
    intent: sequence.input,
    outcome: projectAdmissionOutcome(
      await createObstructedWriteAdmission({
        runtime,
        context,
        sequence,
        recoveryEvidence,
        obstruction,
        ...prepared,
      }),
      recoveryEvidence.basis
    ),
    evidence: recoveryEvidence,
    repairHints: obstruction.repairHints,
  });
}

function requirePreparedWriteAttempt(
  attempt: WriteAttempt,
  error: WarpError
): PreparedWriteAttempt {
  if (attempt.basis === undefined) {
    throw error;
  }
  if (attempt.evaluation === undefined) {
    throw error;
  }
  return { basis: attempt.basis, evaluation: attempt.evaluation };
}

function requirePublishedWriteAttempt(
  attempt: WriteAttempt,
  error: WarpError,
): PublishedWriteAttempt {
  const prepared = requirePreparedWriteAttempt(attempt, error);
  if (attempt.publishedEntities === undefined) {
    throw error;
  }
  return { ...prepared, publishedEntities: attempt.publishedEntities };
}

function missingPublishedBasisError(): WarpError {
  return new WarpError('Published write is missing its admission basis', 'E_WRITE_ADMISSION_BASIS');
}

async function derivedWriteReceipt(
  fields: PublishedWriteFields & PublishedWriteAttempt,
): Promise<TimelineWriteReceipt<WriteIntentInput>> {
  const { runtime, sequence } = fields;
  const evidence = await committedWriteEvidence(fields);
  const occurrences = publishedEntityOccurrences(fields, evidence);
  return new TimelineWriteReceipt({
    lane: runtime.worldlineName,
    writer: runtime.writerId,
    intent: sequence.input,
    outcome: projectAdmissionOutcome(createDerivedWriteAdmission(fields), evidence.basis),
    evidence,
    ...(occurrences.length === 0 ? {} : { occurrences }),
  });
}

function publishedEntityOccurrences(
  fields: PublishedWriteFields & PublishedWriteAttempt,
  evidence: Evidence,
): readonly EntityOccurrence[] {
  const { patch, sha } = fields.publication;
  return Object.freeze(
    fields.publishedEntities.map((coordinate) =>
      createEntityOccurrence({
        context: patch.context,
        dot: coordinate.dot,
        evidence,
        eventId: new EventId(patch.lamport, patch.writer, sha, coordinate.opIndex),
        intent: coordinate.intent,
        receiptWriter: fields.runtime.writerId,
        subject: coordinate.subject,
        worldline: fields.runtime.worldlineName,
      }),
    ),
  );
}

async function committedWriteEvidence(fields: PublishedWriteFields): Promise<Evidence> {
  try {
    return await createWriteEvidence({
      runtime: fields.runtime,
      context: fields.context,
      patchSha: fields.publication.sha,
      retentionWitness: fields.publication.retention,
    });
  } catch {
    // The patch is published; return an honest basis without claiming correlated support.
    return fields.recoveryEvidence;
  }
}

const DIRECT_WRITE_FAILURE_FACTORIES: ReadonlyMap<string, () => OperationalWriteFailure> = new Map([
  ['E_PATCH_NO_STATE', missingWriteBasisFailure],
  ['E_PATCH_DELETE_WITH_DATA', attachedDataFailure],
  ['E_PATCH_NODE_ALREADY_EXISTS', nodeAlreadyExistsFailure],
  ['E_PATCH_EMPTY', emptyPatchFailure],
]);

export function operationalWriteFailure(error: WarpError): OperationalWriteFailure | null {
  const direct = DIRECT_WRITE_FAILURE_FACTORIES.get(error.code);
  if (direct !== undefined) {
    return direct();
  }
  if (invalidObservationMetadata(error)) {
    return missingWriteBasisFailure();
  }
  return isMissingOwner(error) ? missingEntityFailure() : writerCasFailure(error);
}

function missingWriteBasisFailure(): OperationalWriteFailure {
  return {
    reason: AdmissionObstructionReason.unsupportedEvidence('git-warp.write.missing-bounded-basis'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'missing-bounded-write-basis',
    requiredEvidence: 'bounded-write-basis',
    repairHints: MATERIALIZE_HINT,
  };
}

function attachedDataFailure(): OperationalWriteFailure {
  return {
    reason: AdmissionObstructionReason.lawViolation('git-warp.write.delete-with-attached-data'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'delete-target-has-attached-data',
    requiredEvidence: 'detached-write-target',
    repairHints: [],
  };
}

function nodeAlreadyExistsFailure(): OperationalWriteFailure {
  return {
    reason: AdmissionObstructionReason.lawViolation('git-warp.write.node-already-exists'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'node-already-exists',
    requiredEvidence: 'absent-write-target',
    repairHints: [],
  };
}

function emptyPatchFailure(): OperationalWriteFailure {
  return {
    reason: AdmissionObstructionReason.lawViolation('git-warp.write.empty-patch'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'empty-patch',
    requiredEvidence: 'non-empty-write-operations',
    repairHints: [],
  };
}

function missingEntityFailure(): OperationalWriteFailure {
  return {
    reason: AdmissionObstructionReason.lawViolation('git-warp.write.entity-not-found'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'write-target-does-not-exist',
    requiredEvidence: 'existing-write-target',
    repairHints: [],
  };
}

function writerCasFailure(error: WarpError): OperationalWriteFailure | null {
  if (!(error instanceof WriterError) || error.code !== 'WRITER_CAS_CONFLICT') {
    return null;
  }
  if (error.actualSha === undefined) {
    return null;
  }
  return {
    reason: AdmissionObstructionReason.staleBasis('git-warp.write.writer-frontier-advanced'),
    retry: AdmissionRetryDisposition.afterChange(),
    condition: 'writer-frontier-advanced',
    requiredEvidence: 'current-writer-basis',
    destinationHeadSha: error.actualSha,
    repairHints: MATERIALIZE_HINT,
  };
}

function canonicalWriteOwnerTargets(descriptor: CanonicalIntentDescriptor): readonly string[] {
  if ('id' in descriptor) {
    return [descriptor.id];
  }
  return descriptor.kind === 'edge.unlink' ? [descriptor.from, descriptor.to] : [];
}

function writeOwnerTargets(intent: Intent): readonly string[] {
  const { descriptor } = intent;
  if (isCanonicalIntentDescriptor(descriptor)) {
    return canonicalWriteOwnerTargets(descriptor);
  }
  return legacyWriteOwnerTargets(descriptor);
}

function legacyWriteOwnerTargets(
  descriptor: Exclude<Intent['descriptor'], CanonicalIntentDescriptor>,
): readonly string[] {
  if (descriptor.kind === 'node.remove') { return [descriptor.subject]; }
  if (isReferenceIntentDescriptor(descriptor)) { return referenceWriteTargets(descriptor).nodes; }
  return isContentIntentDescriptor(descriptor)
    ? ('subject' in descriptor ? [descriptor.subject] : [descriptor.from, descriptor.to])
    : [];
}

function isMissingOwner(error: WarpError): boolean {
  return error.code === 'E_PATCH_ENTITY_NOT_FOUND' || error.code === 'E_PATCH_CONTENT_UNKNOWN_NODE'
    || error.code === 'E_PATCH_EDGE_PROP_UNKNOWN_EDGE' || error.code === 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED';
}

const INVALID_PATCH_METADATA_CODES: ReadonlySet<string> = new Set([
  'E_PATCH_MALFORMED', 'E_PATCH_SCHEMA', 'E_PATCH_WRITER', 'E_PATCH_LAMPORT',
  'E_PATCH_OPS', 'E_PATCH_METADATA_ENTRY', 'E_PATCH_METADATA_TYPE',
]);

/** Patch history that does not decode or is malformed, as a write observation meets it. */
export function invalidObservationMetadata(error: WarpError): boolean {
  if (error instanceof MessageCodecError || error instanceof CrdtError) { return true; }
  if (error instanceof SyncError) { return error.code === 'E_SYNC_PATCH_HISTORY'; }
  return error instanceof PatchError && INVALID_PATCH_METADATA_CODES.has(error.code);
}
