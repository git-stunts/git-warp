import OperationPolicyPort, { type OperationPolicyExecuteOptions } from '../../src/ports/OperationPolicyPort.ts';

/** Runs every operation once and records the options of each execution and stream. */
export default class RecordingOperationPolicy extends OperationPolicyPort {
  readonly executions: OperationPolicyExecuteOptions[] = [];
  readonly streams: OperationPolicyExecuteOptions[] = [];

  override async execute<T>(
    operation: (signal?: AbortSignal) => Promise<T>,
    options: OperationPolicyExecuteOptions = {},
  ): Promise<T> {
    this.executions.push(options);
    return await operation(options.signal);
  }

  override async stream<T>(
    operation: (signal?: AbortSignal) => Promise<AsyncIterable<T>>,
    options: OperationPolicyExecuteOptions = {},
  ): Promise<AsyncIterable<T>> {
    this.streams.push(options);
    return await operation(options.signal);
  }
}
