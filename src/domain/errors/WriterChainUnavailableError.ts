import WarpError from './WarpError.ts';

/**
 * A writer's chain could not be read because its Git host failed the read (#1074 review F-39).
 * It is not evidence about a publication either way, and not a defect in this package. Only the
 * publication history adapter throws it, with the host's failure as its `cause`.
 */
export default class WriterChainUnavailableError extends WarpError {
  declare cause: Error;

  constructor(operation: string, cause: Error) {
    super(`The writer chain could not ${operation}: ${cause.message}`, 'E_WRITER_CHAIN_UNAVAILABLE', { context: { operation } });
    this.cause = cause;
  }
}
