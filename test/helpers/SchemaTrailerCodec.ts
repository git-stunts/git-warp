import { TrailerCommitMessageCodecAdapter } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import type { PatchCommitMessage } from '../../src/ports/CommitMessageCodecPort.ts';

/** Encodes each patch commit with the schema trailer that the test selects (#1433). */
export default class SchemaTrailerCodec extends TrailerCommitMessageCodecAdapter {
  readonly #schema: number;

  constructor(schema: number) {
    super();
    this.#schema = schema;
  }

  override encodePatch(message: PatchCommitMessage): string {
    return super.encodePatch({ ...message, schema: this.#schema });
  }
}
