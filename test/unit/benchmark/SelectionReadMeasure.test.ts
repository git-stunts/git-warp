import { afterEach, describe, expect, it, vi } from 'vitest';

import NodeSelection from '../../../src/domain/api/NodeSelection.ts';
import NodeSelectionPlan from '../../../src/domain/services/read/NodeSelectionPlan.ts';
import ReadMeter from '../../../src/domain/services/read/ReadMeter.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import { foldSelection, nodeAdd, selectionEntry } from '../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import selectedIds from '../../helpers/selectedIds.ts';
import SelectionReadMeasure from '../../performance/selection-memory/SelectionReadMeasure.ts';

const criteria = { properties: ['marked'] };

async function matchingNodes(count: number) {
  const store = new InMemoryConeRecordStore();
  const ops = Array.from({ length: count }, (_, index) => {
    const id = `node-${String(index)}`;
    return [nodeAdd(id, 'writer', index + 1), new NodePropSet(id, 'marked', 'yes')];
  }).flat();
  const root = await foldSelection(store, [selectionEntry('writer', ops)]);
  return { store, root };
}

describe('Selection read witnesses (#816)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('does not report an empty set when the meter refuses the first matching node', async () => {
    const at = await matchingNodes(1);
    expect(await selectedIds(at, 'node', criteria)).toEqual(['node-0']);
    vi.spyOn(ReadMeter.prototype, 'chargeReading').mockReturnValue(false);
    await expect(selectedIds(at, 'node', criteria)).rejects.toThrow('the selection does not fit one ample page');
  });

  it('rejects a partial measurement when the meter refuses the second match', async () => {
    const { store, root } = await matchingNodes(2);
    const measure = new SelectionReadMeasure(store, root);
    const plan = new NodeSelectionPlan(NodeSelection.of(criteria));
    vi.spyOn(ReadMeter.prototype, 'chargeReading').mockReturnValueOnce(true).mockReturnValue(false);
    await expect(measure.run('marked', plan, 2)).rejects.toThrow('the selection marked stopped before its end');
  });

  it('counts the last match after a full page of 1,000', async () => {
    const { store, root } = await matchingNodes(1_001);
    const measure = new SelectionReadMeasure(store, root);
    const plan = new NodeSelectionPlan(NodeSelection.of(criteria));
    expect(await measure.run('marked', plan, 1_001)).toMatchObject({ selected: 1_001, pages: 2 });
  });
});
