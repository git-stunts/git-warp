import { describe, expect, it } from 'vitest';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestMemoryFixture, { type AdvanceCensus } from '../../../../helpers/ConeIngestMemoryFixture.ts';

/** Samples the reachable decoded patches before every read, so no peak is missed. */
async function fromEmpty(writers: readonly string[], patchesPerWriter: number): Promise<AdvanceCensus> {
  const fixture = new ConeIngestMemoryFixture();
  for (const writer of writers) {
    await fixture.appendChain(writer, patchesPerWriter);
  }
  return await fixture.measuredAdvance(1);
}

async function baseWalk(basePatches: number): Promise<AdvanceCensus> {
  const fixture = new ConeIngestMemoryFixture();
  await fixture.appendChain('base', basePatches);
  expect(await fixture.advance()).toBeInstanceOf(ConeIngestAdvanced);
  await fixture.appendUnmatchedLegacyPatch('late', 'base');
  return await fixture.measuredAdvance(1);
}

describe('ConeIngest keeps a bounded number of decoded patches (#1512, Baker Street F-6)', () => {
  it('keeps no more patches for a longer writer chain', async () => {
    const short = await fromEmpty(['w1'], 4);
    const long = await fromEmpty(['w1'], 12);
    expect(short.outcome).toBeInstanceOf(ConeIngestAdvanced);
    expect(long.outcome).toBeInstanceOf(ConeIngestAdvanced);
    expect([short.patchReads, long.patchReads]).toEqual([4, 12]);
    expect(long.peakLivePatches).toBe(short.peakLivePatches);
  });

  it('keeps no more patches for more writers', async () => {
    const few = await fromEmpty(['w1', 'w2'], 3);
    const many = await fromEmpty(['w1', 'w2', 'w3', 'w4', 'w5'], 3);
    expect([few.patchReads, many.patchReads]).toEqual([6, 15]);
    expect(many.peakLivePatches).toBe(few.peakLivePatches);
  });
});

describe('ConeIngest walks a base writer and keeps none of its patches (#1512, Baker Street F-12)', () => {
  it('reads the whole base chain, and keeps no more patches for a longer one', async () => {
    const short = await baseWalk(4);
    const long = await baseWalk(12);
    expect(long.outcome).toBeInstanceOf(ConeIngestAdvanced);
    // The legacy patch, the direct read of the base tip, and every base patch.
    expect([short.patchReads, long.patchReads]).toEqual([6, 14]);
    expect(long.peakLivePatches).toBe(short.peakLivePatches);
  });
});
