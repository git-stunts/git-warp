import { describe, expect, it } from 'vitest';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import {
  AMPLE,
  completionCost,
  type Fixture,
  fixture,
  last,
  type Mode,
  MODES,
  out,
  pairedFixtures,
  physicalReads,
  prefixRecords,
  readingsOf,
  type Run,
  trace,
} from '../../../../helpers/coneTraversalNoninterference.ts';

describe.each(MODES)('traversal noninterference: $name (#1437)', (mode) => {
  const paired = (): Fixture[] => pairedFixtures(mode);

  it('charges one record for the origin, and one record and the canonical bytes for each reading, plus one for each kept node', async () => {
    const cost = await completionCost(mode);
    const kept = new Set(mode.readings.flatMap((reading) => {
      const [, from = '', to = '', depth = ''] = /^(.+)>(.+):.+@(\d+)$/u.exec(reading) ?? [];
      return Number(depth) < mode.aperture.maxDepth ? [from, to] : [];
    }));
    kept.delete('a');
    expect(cost.records).toBe(1 + mode.readings.length + kept.size);
    expect(cost.bytes).toBeGreaterThan(mode.readings.length * 40);
  });

  it.each([1, 2])('gives the same pages at page size %i with record budgets just below, at and above completion', async (size) => {
    const cost = await completionCost(mode);
    const others = paired();
    for (const records of [1, cost.records - 1, cost.records, cost.records + 1]) {
      const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [records], size });
      expect(last(baseline)).toMatchObject(records < cost.records
        ? { status: 'budget-exhausted', continues: false }
        : { status: 'completed', coverage: 'CompleteCoverage', aggregate: { records: cost.records, bytes: cost.bytes } });
      if (records >= cost.records) {
        // No page is empty, and no page follows the last reading.
        expect(readingsOf(baseline)).toEqual(mode.readings);
        expect(baseline).toHaveLength(Math.ceil(mode.readings.length / size));
      }
      for (const other of others) {
        expect(await trace(other, mode, { records: [records], size })).toEqual(baseline);
      }
    }
  });

  it('charges records and bytes together at byte budgets just below, at and above completion', async () => {
    const cost = await completionCost(mode);
    const others = paired();
    for (const bytes of [1, cost.bytes - 1, cost.bytes, cost.bytes + 1]) {
      for (const size of [1, 2]) {
        const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], bytes, size });
        const end = last(baseline);
        if (bytes < cost.bytes) {
          // The reading that does not fit charged no record: the aggregate holds only emitted readings.
          const emitted = readingsOf(baseline).length;
          expect(end).toMatchObject({ status: 'budget-exhausted', continues: false });
          expect(emitted).toBeLessThan(mode.readings.length);
          expect(end).toMatchObject({ aggregate: { records: await prefixRecords(mode, emitted) } });
        } else {
          expect(end).toMatchObject({ status: 'completed', coverage: 'CompleteCoverage', aggregate: cost });
        }
        for (const other of others) {
          expect(await trace(other, mode, { records: [AMPLE], bytes, size })).toEqual(baseline);
        }
      }
    }
  });

  it.each([1, 2, 3])('gives the same pages when the grant of a resumed page narrows to %i records and the next one widens', async (narrow) => {
    const cost = await completionCost(mode);
    const run: Run = { records: [cost.records, narrow, cost.records], size: 1 };
    const baseline = await trace(fixture(mode, 0, 'distinct'), mode, run);

    // The first page continues, so the narrower grant governs a resumed page.
    expect(baseline.length).toBeGreaterThanOrEqual(2);
    expect(baseline[0]).toMatchObject({ readings: mode.readings.slice(0, 1), status: 'completed', continues: true });
    for (const other of paired()) {
      expect(await trace(other, mode, run)).toEqual(baseline);
    }
  });

  it('opens the same number of cone records for every hidden count, and fails the same way at guard ceilings just below, at and above it', async () => {
    const reads = await physicalReads(fixture(mode, 0, 'distinct'), mode);
    const others = paired();
    for (const other of others) {
      // The guard counts what the store counts, and hidden adjacency adds no read.
      expect(await physicalReads(other, mode)).toBe(reads);
    }
    for (const guard of [0, reads - 1, reads, reads + 1]) {
      const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100, guard });
      expect(baseline).toHaveLength(1);
      expect(baseline[0]).toMatchObject(guard < reads
        ? { status: 'failed', cause: 'traversal-physical-guard-exceeded', continues: false }
        : { status: 'completed', coverage: 'CompleteCoverage', readings: mode.readings });
      for (const other of others) {
        expect(await trace(other, mode, { records: [AMPLE], size: 100, guard })).toEqual(baseline);
      }
    }
  });
});

describe('traversal over removed edges and nodes (#1437)', () => {
  it('reads no removed edge and no edge to a removed node, and charges nothing for them', async () => {
    const mode: Mode = {
      name: 'removals', aperture: out({ maxDepth: 2, direction: TraversalDirection.OUT }),
      base: [['a', 'b', 'links'], ['a', 'c', 'links'], ['a', 'd', 'links'], ['d', 'e', 'links']],
      readings: ['a>d:links@1', 'd>e:links@2'], hidden: () => ['a', 'a', 'links'],
    };
    const { store, feed, lane } = fixture(mode, 0, 'distinct');
    // The base patch gives nodes a..e the dots 1..5 and the edges the dots 6..9.
    feed.append('bob', [
      new EdgeRemove({ from: 'a', to: 'b', label: 'links', observedDots: [Dot.encode(new Dot('alice', 6))] }),
      new NodeRemove('c', [Dot.encode(new Dot('alice', 3))]),
    ]);

    const pages = await trace({ store, feed, lane }, mode, { records: [AMPLE], size: 100 });

    expect(pages).toHaveLength(1);
    // The origin, two readings and the kept node `d`.
    expect(pages[0]).toMatchObject({ readings: mode.readings, status: 'completed', records: 4 });
  });

  it('reads no edge of a removed origin, and charges the origin only', async () => {
    const mode: Mode = {
      name: 'removed origin', aperture: out({ maxDepth: 2, direction: TraversalDirection.BOTH }),
      base: [['a', 'b', 'links'], ['c', 'a', 'links']], readings: [], hidden: () => ['a', 'a', 'links'],
    };
    const { store, feed, lane } = fixture(mode, 0, 'distinct');
    // The base patch gives nodes a, b, c the dots 1, 2, 3.
    feed.append('bob', [new NodeRemove('a', [Dot.encode(new Dot('alice', 1))])]);

    const pages = await trace({ store, feed, lane }, mode, { records: [AMPLE], size: 100 });

    expect(pages).toEqual([expect.objectContaining({ readings: [], status: 'completed', coverage: 'CompleteCoverage', records: 1, bytes: 0, continues: false })]);
  });
});
