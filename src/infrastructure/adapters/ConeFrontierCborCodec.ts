import z from 'zod';
import MintId from '../../domain/crdt/MintId.ts';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeFrontier from '../../domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../domain/services/cone/ConeWriterPosition.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import StoredConePart from './StoredConePart.ts';

const FRONTIER_KIND = 'cone-frontier';
const REFUSAL = 'Stored cone frontier does not decode';
const STORED = new StoredConePart(REFUSAL);
const FRONTIER_WIRE = z.object({
  kind: z.literal(FRONTIER_KIND),
  writers: z.array(z.tuple([z.string().refine((spelling) => MintId.isSpelling(spelling)), z.string(), z.number()])),
});

/**
 * CBOR codec for the writer frontier a cone basis has folded. A stored frontier that does not
 * decode, or that names a position no writer can have, is a corrupt cone record, not corrupt patch
 * history: the frontier is derived from the writer chains (#1111).
 */
export default class ConeFrontierCborCodec {
  readonly #codec: CodecPort;

  constructor(codec: CodecPort) {
    this.#codec = codec;
  }

  encode(frontier: ConeFrontier): Uint8Array {
    const writers = frontier.entries().map(([writerId, position]) => [writerId, position.sha, position.lamport]);
    return this.#codec.encode({ kind: FRONTIER_KIND, writers });
  }

  decode(bytes: Uint8Array): ConeFrontier {
    const parsed = FRONTIER_WIRE.safeParse(STORED.decoded(this.#codec, bytes));
    if (!parsed.success) {
      throw new ConeRecordError(REFUSAL, { code: 'E_CONE_RECORD_CORRUPT' });
    }
    return STORED.built(() => new ConeFrontier(new Map(parsed.data.writers.map(([writerId, sha, lamport]) => [
      writerId, new ConeWriterPosition(sha, lamport),
    ]))));
  }
}
