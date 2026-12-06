import { describe, expect, it } from 'vitest';
import { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryRoot from '../../../src/domain/retained/SelectionDirectoryRoot.ts';
import { planeDifferences, type SelectionPlane, type SelectionPlaneRecord } from '../../helpers/coneSelectionFolds.ts';
import { leafChunks } from '../../helpers/selectionLeafChunks.ts';

// The plane comparison that the selection oracles use (#1292): it must report a
// directory root that differs, not only blocks and leaves.

/** A liveness root of the node set that lists `ends` boundary chunks. */
function rootOf(ends: number): SelectionDirectoryRoot {
  return new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node', ends: leafChunks(ends, 'boundary') });
}

function plane(...records: readonly SelectionPlaneRecord[]): SelectionPlane {
  return new Map(records.map((record): [string, SelectionPlaneRecord] => [record.key().toString(), record]));
}

describe('planeDifferences (#1292)', () => {
  it('finds no difference between equal roots', () => {
    expect(planeDifferences(plane(rootOf(2)), plane(rootOf(2)))).toEqual([]);
  });

  it('reports a root whose ends differ', () => {
    const left = rootOf(1);
    expect(planeDifferences(plane(left), plane(rootOf(2)))).toEqual([left.key().toString()]);
  });

  it('reports a root that only the left plane holds', () => {
    const left = rootOf(1);
    expect(planeDifferences(plane(left), plane())).toEqual([left.key().toString()]);
  });

  it('reports a root that only the right plane holds', () => {
    const right = rootOf(1);
    expect(planeDifferences(plane(), plane(right))).toEqual([right.key().toString()]);
  });
});
