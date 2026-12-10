import type { OpticAnswer } from '../../domain/api/OpticAnswer.ts';
import OpticReading from '../../domain/api/OpticReading.ts';
import RegisterPlurality from '../../domain/api/RegisterPlurality.ts';
import type ConcurrentValue from '../../domain/api/ConcurrentValue.ts';
import { propValueFromSnapshot } from '../../domain/services/state/StateReaderContext.ts';
import type CodecPort from '../../ports/CodecPort.ts';

/** Encodes the value and every concurrent value with the byte codec used by custody. */
export default class RetainedReadingCodec {
  readonly #codec: CodecPort;

  constructor(codec: CodecPort) { this.#codec = codec; }

  encode(answer: OpticAnswer): Uint8Array {
    if (!(answer instanceof OpticReading)) { return this.#codec.encode(answer); }
    const plurality = answer.plurality.map(contender => contender instanceof RegisterPlurality
      ? { ...contender, winner: concurrent(contender.winner), siblings: contender.siblings.map(concurrent) }
      : contender);
    return this.#codec.encode({ ...answer, value: propValueFromSnapshot(answer.value), plurality });
  }
}

function concurrent(entry: ConcurrentValue) {
  return { writer: entry.writer, value: propValueFromSnapshot(entry.value) };
}
