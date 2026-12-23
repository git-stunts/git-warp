import MessageCodecError from '../../src/domain/errors/MessageCodecError.ts';
import type CodecValue from '../../src/domain/types/codec/CodecValue.ts';
import type CodecPort from '../../src/ports/CodecPort.ts';
import type { CodecDecodeBound } from '../../src/ports/CodecPort.ts';
import AcceptedCborBlob from './AcceptedCborBlob.ts';
import RefusedCborBlob from './RefusedCborBlob.ts';

/** Decodes fixture blobs with one codec and decode bound, and records what happened to each. */
export default class CborBlobClassifier {
  private readonly codec: CodecPort;
  private readonly bound: CodecDecodeBound;

  constructor(codec: CodecPort, bound: CodecDecodeBound) {
    this.codec = codec;
    this.bound = bound;
    Object.freeze(this);
  }

  /** Accepted when the blob decodes; refused with the codec's typed reason otherwise. */
  classify(oid: string, bytes: Uint8Array): AcceptedCborBlob | RefusedCborBlob {
    try {
      return new AcceptedCborBlob(oid, holdsBytes(this.codec.decodeWithin<CodecValue>(bytes, this.bound)));
    } catch (error) {
      if (!(error instanceof MessageCodecError)) {
        throw error;
      }
      const reason = error.context['reason'];
      return new RefusedCborBlob(oid, typeof reason === 'string' ? reason : error.code);
    }
  }
}

function holdsBytes(value: CodecValue): boolean {
  if (value instanceof Uint8Array) {
    return true;
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.values(value).some(holdsBytes);
}
