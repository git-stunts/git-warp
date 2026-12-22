import { coneObstructionFailure } from '../../api/ConeObstructionFailure.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import InvalidWriterRefNamespaceError from '../../errors/InvalidWriterRefNamespaceError.ts';
import type CapturedConeBasis from '../cone/CapturedConeBasis.ts';
import ConeCapturedBasisObstruction from '../cone/ConeCapturedBasisObstruction.ts';
import type ConeObstruction from '../cone/ConeObstruction.ts';
import StrandTraversalCapture from '../cone/StrandTraversalCapture.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import readOperationalFailure, { readObstructionHints } from './ReadOperationalFailure.ts';

/** Failure cause settled when traversal basis capture is unavailable (#1052). */
export const CAPTURE_UNAVAILABLE = 'captured-traversal-unavailable';

/** Captured traversal metadata for either a worldline lane or a strand (#1052). */
export type TraversalCapture = CapturedConeBasis | StrandTraversalCapture;

/** Operational failure captured before traversal authorization and deferred until access is granted (#1484). */
export class DeferredCaptureFailure {
  readonly cause: string;

  constructor(cause: string) {
    this.cause = cause;
    Object.freeze(this);
  }
}

/** Traversal capture state carried from admission through access authorization (#1484). */
export type AdmittedCapture = TraversalCapture | DeferredCaptureFailure | null;

/** Captures traversal metadata; defers writer-ref namespace diagnostics until after access is granted (#1484). */
export async function captureTraversalOutcome(
  captureTraversal: (() => Promise<TraversalCapture>) | null,
  receipt: ObservationReceipts,
): Promise<TraversalCapture | DeferredCaptureFailure | OpticReceipt> {
  if (captureTraversal === null) {
    return receipt.failed(CAPTURE_UNAVAILABLE);
  }
  try {
    return await captureTraversal();
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return classifyCaptureError(error, receipt);
  }
}

function classifyCaptureError(error: Error, receipt: ObservationReceipts): DeferredCaptureFailure | OpticReceipt {
  if (error instanceof InvalidWriterRefNamespaceError) {
    return new DeferredCaptureFailure(error.code);
  }
  if (readOperationalFailure(error, 'opening') !== null) {
    return receipt.failed(CAPTURE_UNAVAILABLE);
  }
  throw error;
}

/** Resolves a strand traversal capture after authorization, or returns a lane capture directly (#1052). */
export async function resolveTraversalCapture(capture: TraversalCapture | null): Promise<CapturedConeBasis | null> {
  return capture instanceof StrandTraversalCapture ? await capture.resolve() : capture;
}

/** Settles an operational reading failure into a failed receipt, rethrowing unexpected defects (#1052). */
export function readingFailure(error: Error, receipts: ObservationReceipts): OpticReceipt {
  const cause = readOperationalFailure(error, 'reading');
  if (cause === null) {
    throw error;
  }
  return receipts.failed(cause);
}

/** Translates a `ConeObstruction` into a failed `OpticReceipt` (#1052). */
export function coneObstructionReceipt(obstruction: ConeObstruction, receipt: ObservationReceipts): OpticReceipt {
  if (obstruction instanceof ConeCapturedBasisObstruction) {
    return receipt.failed(CAPTURE_UNAVAILABLE);
  }
  return receipt.failed(coneObstructionFailure(obstruction).reason, { repairHints: readObstructionHints(obstruction) });
}
