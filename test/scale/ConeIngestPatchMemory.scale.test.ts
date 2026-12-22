/**
 * Scale-verification lane (#1512, `npm run test:scale`): the decoded patches that one
 * `ConeIngest` advance keeps reachable, against the length of the history it reads.
 *
 * The two cases are the ones that read a whole history: a from-empty advance over several
 * writers, and an advance over one small legacy patch that walks a stored base writer.
 */
import { describe, expect, it } from 'vitest';
import ConeIngestAdvanced from '../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestMemoryFixture, { type AdvanceCensus } from '../helpers/ConeIngestMemoryFixture.ts';

const WRITERS = ['w1', 'w2', 'w3', 'w4'];
const SMALL = 400;
const LARGE = 1600;
const HEAP_SAMPLE = 500;
const CASE_TIMEOUT_MS = 600_000;

async function fromEmpty(patches: number): Promise<AdvanceCensus> {
  const fixture = new ConeIngestMemoryFixture();
  for (const writer of WRITERS) {
    await fixture.appendChain(writer, patches / WRITERS.length);
  }
  return await fixture.measuredAdvance(patches);
}

async function baseWalk(patches: number): Promise<AdvanceCensus & { readonly bytesPerPatch: number; readonly repeatedReads: number }> {
  const fixture = new ConeIngestMemoryFixture();
  await fixture.appendChain('base', patches);
  expect(await fixture.advance()).toBeInstanceOf(ConeIngestAdvanced);
  await fixture.appendUnmatchedLegacyPatch('late', 'base');
  const census = await fixture.measuredAdvance(patches);
  await fixture.appendUnmatchedLegacyPatch('later', 'base');
  const repeated = await fixture.measuredAdvance(patches);
  return { ...census, repeatedReads: repeated.patchReads, bytesPerPatch: await fixture.heapBytesPerPatch('base', HEAP_SAMPLE) };
}

function report(name: string, small: AdvanceCensus, large: AdvanceCensus): void {
  console.log(`CONE_INGEST_MEMORY ${name}`, JSON.stringify([small, large].map(({ patchReads, peakLivePatches }) => ({ patchReads, peakLivePatches }))));
}

describe('decoded patches that one ConeIngest advance keeps (#1512)', () => {
  it('does not grow with the history of a from-empty advance', async () => {
    const small = await fromEmpty(SMALL);
    const large = await fromEmpty(LARGE);
    report('from-empty', small, large);
    expect([small.outcome, large.outcome].every((outcome) => outcome instanceof ConeIngestAdvanced)).toBe(true);
    expect([small.patchReads, large.patchReads]).toEqual([SMALL, LARGE]);
    expect(large.peakLivePatches).toBe(small.peakLivePatches);
  }, CASE_TIMEOUT_MS);

  it('does not grow with the base history that a legacy patch makes the advance walk', async () => {
    const small = await baseWalk(SMALL);
    const large = await baseWalk(LARGE);
    report('base-walk', small, large);
    console.log('CONE_INGEST_MEMORY bytes-per-patch', small.bytesPerPatch, large.bytesPerPatch);
    console.log('CONE_INGEST_MEMORY reads of a second legacy patch', small.repeatedReads, large.repeatedReads);
    expect([small.outcome, large.outcome].every((outcome) => outcome instanceof ConeIngestAdvanced)).toBe(true);
    expect(large.peakLivePatches).toBe(small.peakLivePatches);
  }, CASE_TIMEOUT_MS);
});
