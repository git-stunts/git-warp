import { describe, expect, it } from 'vitest';
import {
  AMPLE,
  completionCost,
  type Fixture,
  fixture,
  last,
  type Mode,
  MODES,
  pairedFixtures,
  physicalReads,
  type Run,
  trace,
} from '../../../../helpers/coneTraversalNoninterference.ts';

/**
 * #1437, PR 3: a grant restricted by edge label. The hidden edges of these modes have labels
 * that the grant does not authorize. Oracle: the trace of the same request under a grant of
 * every label on the graph with no hidden edge.
 */
const GRANTED: readonly { readonly mode: Mode; readonly grant: readonly string[] }[] = MODES
  .filter((mode) => mode.aperture.labels.labels !== null)
  .flatMap((mode) => [
    { mode, grant: [...(mode.aperture.labels.labels ?? [])] },
    // A grant of more labels than the request, and still not of the hidden ones.
    { mode, grant: [...(mode.aperture.labels.labels ?? []), 'unused'] },
  ]);

describe.each(GRANTED)('traversal under a grant restricted to $grant: $mode.name (#1437)', ({ mode, grant }) => {
  const paired = (): Fixture[] => pairedFixtures(mode);

  it.each([1, 2])('gives the pages of an every-label grant at page size %i, for every hidden count and record budget', async (size) => {
    const cost = await completionCost(mode);
    const fixtures = [fixture(mode, 0, 'distinct'), ...paired()];
    for (const records of [1, cost.records - 1, cost.records, cost.records + 1]) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, { records: [records], size });
      expect(last(oracle)).toMatchObject({ status: records < cost.records ? 'budget-exhausted' : 'completed' });
      for (const other of fixtures) {
        expect(await trace(other, mode, { records: [records], size, grant })).toEqual(oracle);
      }
    }
  });

  it('gives the same pages at byte budgets around completion, and when a resumed grant narrows and widens', async () => {
    const cost = await completionCost(mode);
    const fixtures = [fixture(mode, 0, 'distinct'), ...paired()];
    const runs: Run[] = [
      ...[cost.bytes - 1, cost.bytes].map((bytes) => ({ records: [AMPLE], bytes, size: 2 })),
      { records: [cost.records, 2, cost.records], size: 1 },
    ];
    for (const run of runs) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, run);
      for (const other of fixtures) {
        expect(await trace(other, mode, { ...run, grant })).toEqual(oracle);
      }
    }
  });

  it('fails the same way at guard ceilings just below, at and above the reads of a page', async () => {
    const reads = await physicalReads(fixture(mode, 0, 'distinct'), mode);
    for (const guard of [reads - 1, reads, reads + 1]) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100, guard });
      expect(oracle[0]).toMatchObject({ status: guard < reads ? 'failed' : 'completed' });
      for (const other of paired()) {
        expect(await trace(other, mode, { records: [AMPLE], size: 100, guard, grant })).toEqual(oracle);
      }
    }
  });
});

describe('a request that a label-restricted grant does not cover (#1437)', () => {
  const [labelled] = MODES;
  const everyLabel = MODES.find((mode) => mode.aperture.labels.labels === null);

  it.each([0, 300])('is refused before any cone record is read, with %i hidden edges', async (hidden) => {
    if (labelled === undefined || everyLabel === undefined) {
      throw new TypeError('expected a label-filtered mode and an every-label mode');
    }
    const refused = { readings: [], status: 'refused', cause: 'access-denied: the grant authorizes less than the requested traversal aperture', records: 0, bytes: 0, continues: false };
    const uncovered: readonly { readonly mode: Mode; readonly grant: readonly string[] }[] = [{ mode: everyLabel, grant: ['links'] }, { mode: labelled, grant: ['cites'] }];
    for (const { mode, grant } of uncovered) {
      const built = fixture(mode, hidden, 'distinct');
      const before = built.store.recordReads;

      expect(await trace(built, mode, { records: [AMPLE], size: 2, grant })).toEqual([expect.objectContaining(refused)]);
      expect(built.store.recordReads).toBe(before);
    }
  });
});
