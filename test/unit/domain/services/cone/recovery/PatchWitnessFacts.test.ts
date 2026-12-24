import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import PatchWitnessFacts from '../../../../../../src/domain/services/cone/recovery/PatchWitnessFacts.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';

const SHA = 'a'.repeat(40);
const BOB_SHA = 'b'.repeat(40);

function entryOf(fields: Partial<ConstructorParameters<typeof Patch>[0]>): PatchEntry {
  return new PatchEntry({ sha: SHA, patch: new Patch({ writer: 'alice', lamport: 7, context: {}, ops: [], ...fields }) });
}

describe('PatchWitnessFacts (#1512)', () => {
  it('takes the context, the observed heads, the observed dots and the minted dots', () => {
    const facts = new PatchWitnessFacts(entryOf({
      context: { alice: 3, bob: 2 },
      observedFrontier: new ObservedWriteFrontier('events', [new ObservedWriterHead('bob', BOB_SHA, 5)]),
      ops: [
        new NodeAdd('n', new Dot('alice', 4)),
        new EdgeAdd({ from: 'n', to: 'm', label: 'rel', dot: new Dot('alice', 5) }),
        new NodeRemove('m', [Dot.encode(new Dot('bob', 2))]),
        new NodePropSet('n', 'title', 'not a witness fact'),
      ],
    }));
    expect([facts.sha, facts.writer, facts.lamport, facts.isLegacy]).toEqual([SHA, 'alice', 7, false]);
    expect(new Map(facts.context)).toEqual(new Map([['alice', 3], ['bob', 2]]));
    expect(facts.observedLamports).toEqual([{ writer: 'bob', lamport: 5 }]);
    expect(facts.mintedDots).toEqual([{ writer: 'alice', counter: 4 }, { writer: 'alice', counter: 5 }]);
    expect(facts.observedDots.map(({ writer, counter, target }) => [writer, counter, target.pageSets()])).toEqual([['bob', 2, expect.arrayContaining(['node'])]]);
    expect(facts.selfClock()).toBe(5);
  });

  it('keeps no property value of the patch', () => {
    const facts = new PatchWitnessFacts(entryOf({ ops: [new NodePropSet('n', 'title', 'large value')] }));
    expect(JSON.stringify(facts)).not.toContain('large value');
    expect(facts.isLegacy).toBe(true);
    expect(facts.selfClock()).toBe(0);
  });

  it('returns facts unchanged and refuses anything that is not a patch entry', () => {
    const facts = new PatchWitnessFacts(entryOf({}));
    expect(PatchWitnessFacts.from(facts)).toBe(facts);
    expect(PatchWitnessFacts.from(entryOf({}))).toEqual(facts);
    // @ts-expect-error A plain object is not a PatchEntry.
    expect(() => new PatchWitnessFacts({})).toThrow(ConeRecordError);
  });
});
