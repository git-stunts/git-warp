/**
 * #1649: stored history can hold one dot on several elements (#1022). A
 * remove tombstones the dot on each of them, so the in-memory diff lists
 * each element that it ended, and the receipt reports `applied` when it
 * ended at least one.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import { applyWithDiff, applyWithReceipt, createEmptyState } from '../../../../src/domain/services/JoinReducer.ts';
import type { PatchDiff } from '../../../../src/domain/types/PatchDiff.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';

const SHARED = new Dot('alice', 1);
const SINGLE = new Dot('alice', 2);
const SHA = 'a'.repeat(40);

type Kind = Readonly<{
  kind: string;
  add: (name: string, dot: Dot) => PatchOp;
  remove: (name: string, dots: readonly Dot[]) => PatchOp;
  removed: (diff: PatchDiff) => string[];
}>;

const NODES: Kind = {
  kind: 'nodes',
  add: (name, dot) => new NodeAdd(name, dot),
  remove: (name, dots) => new NodeRemove(name, dots.map(encodeDot)),
  removed: (diff) => [...diff.nodesRemoved].sort(),
};

const EDGES: Kind = {
  kind: 'edges',
  add: (name, dot) => new EdgeAdd({ from: name, to: 't', label: 'l', dot }),
  remove: (name, dots) => new EdgeRemove({ from: name, to: 't', label: 'l', observedDots: dots.map(encodeDot) }),
  removed: (diff) => diff.edgesRemoved.map(({ from }) => from).sort(),
};

function patch(writer: string, lamport: number, ops: PatchOp[]): Patch {
  return new Patch({ writer, lamport, context: {}, ops });
}

/** `keep` and `drop` share one dot; `other`, added last, holds a dot of its own. */
function sharedDotState({ add }: Kind): WarpState {
  const state = createEmptyState();
  applyWithDiff(state, patch('alice', 1, [add('keep', SHARED), add('drop', SHARED), add('other', SINGLE)]), SHA);
  return state;
}

function removal(state: WarpState, op: PatchOp): PatchDiff {
  return applyWithDiff(state, patch('bob', 9, [op]), SHA).diff;
}

describe.each([NODES, EDGES])('a remove of a dot that two $kind hold (#1649)', (kind) => {
  it('the diff lists both holders', () => {
    const diff = removal(sharedDotState(kind), kind.remove('drop', [SHARED]));

    expect(kind.removed(diff)).toEqual(['drop', 'keep']);
  });

  it('the diff also lists the holder of another listed dot', () => {
    const diff = removal(sharedDotState(kind), kind.remove('drop', [SHARED, SINGLE]));

    expect(kind.removed(diff)).toEqual(['drop', 'keep', 'other']);
  });

  it('the diff does not list a holder that keeps another live dot', () => {
    const state = sharedDotState(kind);
    applyWithDiff(state, patch('alice', 2, [kind.add('keep', new Dot('alice', 3))]), SHA);

    expect(kind.removed(removal(state, kind.remove('drop', [SHARED])))).toEqual(['drop']);
  });

  it('with the shared dot dead already, the diff lists the holder of the live dot and the receipt is applied', () => {
    const first = kind.remove('drop', [SHARED]);
    const second = kind.remove('drop', [SHARED, SINGLE]);
    const forDiff = sharedDotState(kind);
    removal(forDiff, first);
    const forReceipt = sharedDotState(kind);
    removal(forReceipt, first);

    const { receipt } = applyWithReceipt(forReceipt, patch('bob', 10, [second]), SHA);

    expect({ removed: kind.removed(removal(forDiff, second)), result: receipt.ops.map((op) => op.result) })
      .toEqual({ removed: ['other'], result: ['applied'] });
  });

  it('a remove of dots that are all dead lists nothing, and the receipt is redundant', () => {
    const state = sharedDotState(kind);
    removal(state, kind.remove('drop', [SHARED]));
    const again = kind.remove('drop', [SHARED]);

    expect(kind.removed(removal(state, again))).toEqual([]);
    expect(applyWithReceipt(state, patch('bob', 11, [again]), SHA).receipt.ops.map((op) => op.result)).toEqual(['redundant']);
  });
});
