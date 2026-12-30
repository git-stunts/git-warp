import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import type LogFields from '../../domain/types/log/LogFields.ts';
import type CodecPort from '../../ports/CodecPort.ts';

/**
 * One stored part of the derived cone while it is read back (#1111). A part that the codec cannot
 * decode, or that its own classes refuse, is a corrupt cone record, not corrupt patch history: the
 * cone is derived from the writer chains. The corruption keeps the first failure as its `cause`.
 */
export default class StoredConePart {
  readonly #refusal: string;
  readonly #context: LogFields;

  constructor(refusal: string, context: LogFields = {}) {
    this.#refusal = refusal;
    this.#context = context;
    Object.freeze(this);
  }

  /** Decodes stored bytes. The codec gives no signal that separates malformed bytes from a defect, so each throw is corruption. */
  decoded(codec: CodecPort, bytes: Uint8Array): unknown {
    try {
      return codec.decode<unknown>(bytes);
    } catch (error) {
      throw this.#corrupt(error);
    }
  }

  /** Builds the part from its decoded fields. A refusal of a value is corruption; a defect stays a defect. */
  built<T>(build: () => T): T {
    try {
      return build();
    } catch (error) {
      throw error instanceof WarpError && !isVerdictOnStoredData(error) ? this.#corrupt(error) : error;
    }
  }

  #corrupt(cause: unknown): ConeRecordError {
    const corrupt = new ConeRecordError(this.#refusal, { code: 'E_CONE_RECORD_CORRUPT', context: this.#context });
    corrupt.cause = cause;
    return corrupt;
  }
}

/** Whether a decoder already judged the stored data, for example as corrupt or over the decode bound. */
function isVerdictOnStoredData(error: WarpError): boolean {
  return error instanceof ConeRecordError && error.code !== 'E_CONE_RECORD_INVALID';
}
