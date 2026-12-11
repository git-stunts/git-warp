import { describe, expect, it } from 'vitest';
import { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBranch from '../../../src/domain/retained/SelectionDirectoryBranch.ts';
import { planeDifferences, type SelectionPlane, type SelectionPlaneRecord } from '../../helpers/coneSelectionFolds.ts';
import { directoryRoots } from '../../helpers/selectionDirectoryFixtures.ts';

const [address] = directoryRoots({ index: LIVENESS_INDEX, set: 'node' });
const rootOf = (occupied: number): SelectionDirectoryBranch => new SelectionDirectoryBranch(address, '', Array.from({ length: 4 }, (_unused, digit) => (occupied >> digit) & 1));

function plane(...records: readonly SelectionPlaneRecord[]): SelectionPlane {
  return new Map(records.map((record): [string, SelectionPlaneRecord] => [record.key().toString(), record]));
}

describe('planeDifferences (#1292)', () => {
  it('finds no difference between equal roots', () => {
    expect(planeDifferences(plane(rootOf(0b1100)), plane(rootOf(0b1100)))).toEqual([]);
  });

  it('reports a root whose advertised child slots differ', () => {
    const left = rootOf(0b0011);
    expect(planeDifferences(plane(left), plane(rootOf(0b1100)))).toEqual([left.key().toString()]);
  });

  it('reports a root that only the left plane holds', () => {
    const left = rootOf(0b0011);
    expect(planeDifferences(plane(left), plane())).toEqual([left.key().toString()]);
  });

  it('reports a root that only the right plane holds', () => {
    const right = rootOf(0b0011);
    expect(planeDifferences(plane(), plane(right))).toEqual([right.key().toString()]);
  });
});
