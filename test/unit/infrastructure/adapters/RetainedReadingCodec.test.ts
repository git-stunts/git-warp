import { expect, it } from 'vitest';
import OpticReading from '../../../../src/domain/api/OpticReading.ts';
import ImmutableBytes from '../../../../src/domain/services/snapshot/ImmutableBytes.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../../src/application/RuntimeHostNodeDefaults.ts';
import RetainedReadingCodec from '../../../../src/infrastructure/adapters/RetainedReadingCodec.ts';

it('retains nested binary values distinctly from records of numbered keys', () => {
  const codec = getDefaultRuntimeHostNodePorts().codec;
  const retained = new RetainedReadingCodec(codec);
  const bytes = new Uint8Array([0, 254]);
  const value = { binary: [new ImmutableBytes(bytes)], record: { '0': 0, '1': 254 } };
  const reading = new OpticReading({ subject: 'doc', key: 'data', present: true, value });
  expect(codec.decode(retained.encode(reading))).toMatchObject({
    value: { binary: [bytes], record: { '0': 0, '1': 254 } },
  });
});
