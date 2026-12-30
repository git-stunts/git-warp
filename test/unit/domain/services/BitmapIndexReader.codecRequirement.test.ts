import { describe, expect, it, vi } from 'vitest';

import ShardCorruptionError from '../../../../src/domain/errors/ShardCorruptionError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import BitmapIndexReader from '../../../../src/domain/services/index/BitmapIndexReader.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import MockIndexStorage from '../../../helpers/MockIndexStorage.ts';

const MALFORMED = new Uint8Array([0xff, 0xff, 0xff]);

function logger() {
  const value = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() };
  value.child.mockReturnValue(value);
  return value;
}

async function readerOver(shard: Uint8Array, options: { strict: boolean; codec: boolean }) {
  const storage = new MockIndexStorage();
  const log = logger();
  const reader = new BitmapIndexReader({
    indexStore: storage,
    strict: options.strict,
    logger: log,
    ...(options.codec ? { codec: defaultCodec } : {}),
  });
  reader.setup({ 'meta_aa.cbor': await storage.writeBlob(shard) });
  return { reader, log };
}

describe.each([
  ['strict', true],
  ['tolerant', false],
])('BitmapIndexReader codec requirement in %s mode', (_mode, strict) => {
  it('reports a missing codec as a configuration error, not as shard corruption', async () => {
    const { reader, log } = await readerOver(defaultCodec.encode({ aa0001: 0 }), { strict, codec: false });

    const failure = reader.lookupId('aa0001');

    await expect(failure).rejects.toBeInstanceOf(WarpError);
    await expect(failure).rejects.not.toBeInstanceOf(ShardCorruptionError);
    await expect(failure).rejects.toMatchObject({ code: 'E_CODEC_REQUIRED' });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('needs no codec when it decodes no bytes', async () => {
    const { reader } = await readerOver(MALFORMED, { strict, codec: false });

    await expect(reader.lookupId('bb0001')).resolves.toBeUndefined();
  });

  it('reads a valid shard', async () => {
    const { reader, log } = await readerOver(defaultCodec.encode({ aa0001: 7 }), { strict, codec: true });

    await expect(reader.lookupId('aa0001')).resolves.toBe(7);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe('BitmapIndexReader malformed shard handling', () => {
  it('throws shard corruption in strict mode', async () => {
    const { reader } = await readerOver(MALFORMED, { strict: true, codec: true });

    await expect(reader.lookupId('aa0001')).rejects.toBeInstanceOf(ShardCorruptionError);
  });

  it('warns and reads an empty shard in tolerant mode', async () => {
    const { reader, log } = await readerOver(MALFORMED, { strict: false, codec: true });

    await expect(reader.lookupId('aa0001')).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith('Shard decode failed', expect.objectContaining({ shardPath: 'meta_aa.cbor' }));
  });
});
