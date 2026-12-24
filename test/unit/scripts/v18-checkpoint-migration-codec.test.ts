import { describe, expect, it } from 'vitest';

import defaultCodec from '../../../src/infrastructure/codecs/CborCodec.ts';
import {
  V18CheckpointMigrationCodec,
} from '../../../scripts/v18-to-v19/V18CheckpointMigrationCodec.ts';

describe('v18 checkpoint migration codec', () => {
  it('accepts a bounded monolithic artifact rejected by the runtime codec', () => {
    const encoded = defaultCodec.encode(new Uint8Array(6 * 1024 * 1024));

    expect(() => defaultCodec.decode(encoded)).toThrow('exceeds 5242880');
    expect(new V18CheckpointMigrationCodec().decode<Uint8Array>(encoded))
      .toHaveLength(6 * 1024 * 1024);
  });

  it('fails closed at its configured migration byte limit', () => {
    const codec = new V18CheckpointMigrationCodec({ maxDecodeBytes: 64 });
    const encoded = defaultCodec.encode(new Uint8Array(65));

    expect(() => codec.decode(encoded)).toThrow(
      'exceeds migration limit 64',
    );
  });

  it('keeps its code and the validator reason for a structure-bound refusal', () => {
    // 200 nested one-element arrays around an empty array: 201 bytes, far below maxBytes.
    const nested = new Uint8Array(201).fill(0x81);
    nested[200] = 0x80;

    expect(() => new V18CheckpointMigrationCodec().decode(nested)).toThrow(
      expect.objectContaining({
        code: 'E_V18_CHECKPOINT_CBOR_BOUNDS',
        context: { reason: 'nesting depth exceeds the configured maximum' },
      }),
    );
  });
});
