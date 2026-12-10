import type LoggerPort from '../../../ports/LoggerPort.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';

/** Keeps the underlying defect observable when the caller drains a read through its receipt. */
export default function reportUnseenReadDefect(logger: LoggerPort, request: WarpReadRequest, error: Error): void {
  logger.error('A read nobody iterated failed with a defect; its receipt says observation-failed', {
    error, graph: request.graph, observer: request.observer.toString(), purpose: request.purpose.toString(), question: request.question,
  });
}
