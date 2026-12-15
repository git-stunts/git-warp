import WarpError from './WarpError.ts';

/** Error code raised when a writer namespace listing contains a malformed or foreign ref (#1484). */
export const E_INVALID_WRITER_REF_NAMESPACE = 'E_INVALID_WRITER_REF_NAMESPACE';

/** Fail-closed error raised when `writers/` enumeration encounters a malformed or foreign ref (#1484). */
export default class InvalidWriterRefNamespaceError extends WarpError {
  readonly lane: string;
  readonly ref: string;

  constructor(lane: string, ref: string) {
    super(`Invalid writer ref in namespace for lane ${lane}: ${ref}`, E_INVALID_WRITER_REF_NAMESPACE, {
      context: { lane, ref },
    });
    this.lane = lane;
    this.ref = ref;
    Object.freeze(this);
  }
}
