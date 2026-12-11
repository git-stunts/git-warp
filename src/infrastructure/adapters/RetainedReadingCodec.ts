import FoldReading from '../../domain/api/FoldReading.ts';
import EntityAdmission from '../../domain/api/EntityAdmission.ts';
import { AssetHandle } from '@git-stunts/git-cas';
import OpticContentReading from '../../domain/api/OpticContentReading.ts';
import ObservationDependency from '../../domain/services/custody/ObservationDependency.ts';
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

  dependencies(answer: OpticAnswer): readonly ObservationDependency[] {
    if (!(answer instanceof OpticContentReading) || answer.attachment === null) { return []; }
    return [new ObservationDependency('tree', AssetHandle.parse(answer.attachment.id).oid)];
  }

  encode(answer: OpticAnswer): Uint8Array {
    if (answer instanceof FoldReading) { return this.#codec.encode({ value: propValueFromSnapshot(answer.value) }); }
    if (answer instanceof EntityAdmission) {
      return this.#codec.encode({ ...answer, initialProperties: propValueFromSnapshot(answer.initialProperties) });
    }
    if (!(answer instanceof OpticReading || answer instanceof OpticContentReading)) { return this.#codec.encode(answer); }
    return this.#encodeReading(answer);
  }

  #encodeReading(answer: OpticReading | OpticContentReading): Uint8Array {
    const plurality = answer.plurality.map(contender => contender instanceof RegisterPlurality
      ? { ...contender, winner: concurrent(contender.winner), siblings: contender.siblings.map(concurrent) }
      : contender);
    if (answer instanceof OpticContentReading) {
      const attachment = retainedAttachment(answer);
      return this.#codec.encode({ owner: answer.owner.descriptor, attachment, plurality });
    }
    return this.#codec.encode({ ...answer, value: propValueFromSnapshot(answer.value), plurality });
  }
}

function concurrent(entry: ConcurrentValue) {
  return { writer: entry.writer, value: propValueFromSnapshot(entry.value) };
}

function retainedAttachment(answer: OpticContentReading) {
  return answer.attachment === null ? null : { ...answer.attachment };
}
