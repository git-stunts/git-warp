import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import PatchError from '../../../../src/domain/errors/PatchError.ts';
import requireAddDotOwnership from '../../../../src/domain/services/requireAddDotOwnership.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../../../src/domain/types/ops/PropertyClear.ts';

describe('requireAddDotOwnership', () => {
  it('accepts writer-owned adds with gapped counters, cross-writer removes, and property mutations', () => {
    const patch = new Patch({
      writer: 'alice',
      lamport: 19,
      context: { bob: 4 },
      ops: [
        new NodeAdd('node:a', new Dot('alice', 3)),
        new EdgeAdd({ from: 'node:a', to: 'node:b', label: 'relates', dot: new Dot('alice', 19) }),
        new NodeRemove('node:old', ['bob:2']),
        new EdgeRemove({ from: 'node:old', to: 'node:b', label: 'relates', observedDots: ['bob:4'] }),
        new NodePropSet('node:a', 'title', 'hello'),
        new PropertyClear('node:a', 'obsolete'),
      ],
    });

    expect(() => requireAddDotOwnership(patch)).not.toThrow();
  });

  it('refuses a NodeAdd whose dot belongs to another writer', () => {
    const patch = new Patch({
      writer: 'alice',
      lamport: 2,
      context: {},
      ops: [
        new NodeAdd('node:ok', new Dot('alice', 1)),
        new NodeAdd('node:foreign', new Dot('bob', 7)),
      ],
    });

    expect(() => requireAddDotOwnership(patch)).toThrow(PatchError);
    try {
      requireAddDotOwnership(patch);
    } catch (error) {
      expect(error).toMatchObject({
        code: 'E_PATCH_FOREIGN_ADD_DOT',
        context: {
          writerId: 'alice',
          dotWriterId: 'bob',
          operationIndex: 1,
          operationType: 'NodeAdd',
        },
      });
    }
  });

  it('refuses an EdgeAdd whose dot belongs to another writer', () => {
    const patch = new Patch({
      writer: 'alice',
      lamport: 2,
      context: {},
      ops: [new EdgeAdd({ from: 'node:a', to: 'node:b', label: 'links', dot: new Dot('carol', 5) })],
    });

    expect(() => requireAddDotOwnership(patch)).toThrow(PatchError);
    try {
      requireAddDotOwnership(patch);
    } catch (error) {
      expect(error).toMatchObject({
        code: 'E_PATCH_FOREIGN_ADD_DOT',
        context: {
          writerId: 'alice',
          dotWriterId: 'carol',
          operationIndex: 0,
          operationType: 'EdgeAdd',
        },
      });
    }
  });
});
