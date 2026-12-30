/**
 * @module
 *
 * Public application boundary.
 *
 * Write intents. Observe lanes. Keep receipts.
 *
 * Warp accepts write intents. Optic reads bind an observer to a Warp or Strand
 * and settle with an OpticReceipt. Generated SDKs provide validated Intent
 * and Observer values.
 */

export { default as Runtime } from './src/application/Runtime.ts';
export { default as Warp } from './src/application/Warp.ts';
export type { default as AuthoredWarp } from './src/application/AuthoredWarp.ts';
export { default as WarpAddress } from './src/application/WarpAddress.ts';
export { default as Optic } from './src/application/Optic.ts';
export type { default as OpticQuery } from './src/application/OpticQuery.ts';
export type { default as Strand } from './src/application/Strand.ts';
export type { default as ObservedStrand } from './src/application/ObservedStrand.ts';
export type { default as ObservedWarp } from './src/application/ObservedWarp.ts';
export { default as ObserverIdentity } from './src/domain/api/ObserverIdentity.ts';
export { default as Purpose } from './src/domain/api/Purpose.ts';
export { default as ReadBudget } from './src/domain/api/ReadBudget.ts';
export { default as WarpReadGrant } from './src/domain/api/WarpReadGrant.ts';
export type { default as WarpReadRequest } from './src/domain/api/WarpReadRequest.ts';
export { default as OpticReceipt } from './src/domain/api/OpticReceipt.ts';
export type { OpticReceiptStatus } from './src/domain/api/OpticReceipt.ts';
export { default as CompletedObservationReceipt } from './src/domain/api/CompletedObservationReceipt.ts';
export { default as CancelledObservationReceipt } from './src/domain/api/CancelledObservationReceipt.ts';
export { default as RefusedObservationReceipt } from './src/domain/api/RefusedObservationReceipt.ts';
export { default as FailedObservationReceipt } from './src/domain/api/FailedObservationReceipt.ts';
export { default as BudgetExhaustedObservationReceipt } from './src/domain/api/BudgetExhaustedObservationReceipt.ts';
export type { default as OpticObservation } from './src/domain/api/OpticObservation.ts';
export { default as OpticReading } from './src/domain/api/OpticReading.ts';
export { default as OpticEdgeReading } from './src/domain/api/OpticEdgeReading.ts';
export type { OpticAnswer } from './src/domain/api/OpticAnswer.ts';
export { default as PageSize } from './src/domain/api/PageSize.ts';
export { default as CompleteCoverage } from './src/domain/api/CompleteCoverage.ts';
export { default as ContinuedCoverage } from './src/domain/api/ContinuedCoverage.ts';
export { default as PageSizeContinuedCoverage } from './src/domain/api/PageSizeContinuedCoverage.ts';
export { default as GrantLimitedContinuedCoverage } from './src/domain/api/GrantLimitedContinuedCoverage.ts';
export type { default as PageContinuation } from './src/domain/api/PageContinuation.ts';
export type { default as ReadAccounting } from './src/domain/api/ReadAccounting.ts';
export type { default as NodeSelection, NodeSelectionCriteria } from './src/domain/api/NodeSelection.ts';
export type { default as EdgeSelection, EdgeSelectionCriteria } from './src/domain/api/EdgeSelection.ts';
export { default as TraversalAperture } from './src/domain/api/TraversalAperture.ts';
export type { TraversalBounds } from './src/domain/api/TraversalAperture.ts';
export { default as TraversalDirection } from './src/domain/api/TraversalDirection.ts';
export { default as EdgeLabelFilter } from './src/domain/api/EdgeLabelFilter.ts';
export { default as GitStorage } from './src/application/GitStorage.ts';
export { default as WarpAccessPort } from './src/ports/WarpAccessPort.ts';
export { default as WarpWriteGrant } from './src/domain/api/WarpWriteGrant.ts';
export type { WarpWriteBudget } from './src/domain/api/WarpWriteGrant.ts';
export { default as WarpAccessDenied } from './src/domain/api/WarpAccessDenied.ts';
export type { default as WarpWriteRequest } from './src/domain/api/WarpWriteRequest.ts';
export { default as Coordinate } from './src/domain/api/Coordinate.ts';
export { default as ReplicaIdentity } from './src/domain/api/ReplicaIdentity.ts';
export { default as RetainedWriteReceipt } from './src/domain/api/RetainedWriteReceipt.ts';
export { default as UnretainedWriteReceipt } from './src/domain/api/UnretainedWriteReceipt.ts';
export { default as UnpublishedWriteReceipt } from './src/domain/api/UnpublishedWriteReceipt.ts';
export { default as IndeterminateWriteReceipt } from './src/domain/api/IndeterminateWriteReceipt.ts';
export type { PublicationStatus } from './src/domain/api/PublicationStatus.ts';
export { default as WarpObstructionError } from './src/domain/errors/WarpObstructionError.ts';
export { default as RetentionStoreOpenError } from './src/domain/errors/RetentionStoreOpenError.ts';
export { default as WriteHistoryCorruptError } from './src/domain/errors/WriteHistoryCorruptError.ts';
export { default as WriteHistoryUnavailableError } from './src/domain/errors/WriteHistoryUnavailableError.ts';
export { default as LoggerPort } from './src/ports/LoggerPort.ts';
export type { WarpOpenOptions } from './src/application/WarpOpenOptions.ts';
export type { WarpLocalOptions } from './src/application/WarpLocalOptions.ts';
export type { default as LogFields } from './src/domain/types/log/LogFields.ts';
export type { default as LogFieldValue } from './src/domain/types/log/LogFieldValue.ts';
export type { WriteReceipt } from './src/domain/api/WriteReceipt.ts';
export type { default as WriteAdmission, WriteAdmissionKind } from './src/domain/api/WriteAdmission.ts';
export type { default as WriteOccurrence } from './src/domain/api/WriteOccurrence.ts';
export type { default as WritePublication } from './src/domain/api/WritePublication.ts';
export type { default as WriteRace } from './src/domain/api/WriteRace.ts';
export type { RuntimeOpenOptions } from './src/application/Runtime.ts';
export type { default as Evidence, EvidenceHandle } from './src/domain/api/Evidence.ts';
export type { default as Intent } from './src/domain/api/Intent.ts';
export type { CanonicalIntentDescriptor } from './src/domain/api/CanonicalIntentDescriptor.ts';
export type { UnsetMarker } from './src/domain/api/UnsetMarker.ts';
export type { WriteIntentInput } from './src/domain/api/IntentSequence.ts';
export { default as GraphReference } from './src/domain/graph/reference/GraphReference.ts';
export { default as OwnedGraphReference } from './src/domain/graph/reference/OwnedGraphReference.ts';
export { default as LiveGraphReference } from './src/domain/graph/reference/LiveGraphReference.ts';
export { default as ReferenceSlotPlurality } from './src/domain/graph/reference/ReferenceSlotPlurality.ts';
export type { default as Lane } from './src/domain/api/Lane.ts';
export type { ContentMetadataInput } from './src/domain/api/ContentMetadataInput.ts';
export type { default as StagedContent } from './src/domain/api/StagedContent.ts';
export type { default as Observation } from './src/domain/api/Observation.ts';
export type { ObservationStatus } from './src/domain/api/ObservationReceipt.ts';
export { default as StructuralObserver } from './src/domain/api/StructuralObserver.ts';
export type { WitnessTrace } from './src/domain/api/StructuralObserver.ts';
export { default as FoldReading } from './src/domain/api/FoldReading.ts';
export type { default as Observer } from './src/domain/api/Observer.ts';
export type { ObserverCardinality } from './src/domain/api/Observer.ts';
export type { default as Reading } from './src/domain/api/ObservedReading.ts';
export type {
  ReadingCoordinate,
  ReadingValue,
  SupportReport,
  WitnessReference,
} from './src/domain/api/ObservedReading.ts';
export type { default as Tick } from './src/domain/api/LaneTick.ts';
export { default as EntityAdmission } from './src/domain/api/EntityAdmission.ts';
export type {
  EntityAdmissionInitialProperties,
  EntityAdmissionOccurrenceReference,
  EntityAdmissionOrdering,
  EntityAdmissionOriginReading,
  EntityAdmissionRepresentationReference,
} from './src/domain/api/EntityAdmission.ts';
export type { default as EntityAdmissionInventoryCertificate } from './src/domain/api/EntityAdmissionInventoryCertificate.ts';
export type { Receipt } from './src/domain/api/PublicReceipt.ts';
export type { RepairHint } from './src/domain/api/ReceiptSupport.ts';

export { default as OpticContentReading } from './src/domain/api/OpticContentReading.ts';
export type { default as ContentAttachment } from './src/domain/api/ContentAttachment.ts';
export type { ContentOwnerDescriptor } from './src/domain/api/ContentOwner.ts';

export { default as WarpTraversalReadGrant } from './src/domain/api/WarpTraversalReadGrant.ts';
