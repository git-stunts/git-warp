import type LoggerPort from '../../../ports/LoggerPort.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type ConeObstruction from '../cone/ConeObstruction.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import { coneObstructionReceipt } from './TraversalCaptureOutcome.ts';

/**
 * Settles a read that a cone obstruction ends. The receipt carries the structured cause and the
 * read hints. The instance detail (writer, commit, dot or patch) is an internal diagnostic, so
 * it goes to the logger with that cause and never to the receipt (#1520).
 */
export default function obstructedReadReceipt(run: Readonly<{
  readonly logger: LoggerPort;
  readonly request: WarpReadRequest;
  readonly receipt: ObservationReceipts;
  readonly obstruction: ConeObstruction;
}>): OpticReceipt {
  const { logger, request, obstruction } = run;
  const settled = coneObstructionReceipt(obstruction, run.receipt);
  logger.warn('A read was obstructed', {
    detail: obstruction.describe(), cause: settled.cause,
    graph: request.graph, observer: request.observer.toString(), purpose: request.purpose.toString(), question: request.question,
  });
  return settled;
}
