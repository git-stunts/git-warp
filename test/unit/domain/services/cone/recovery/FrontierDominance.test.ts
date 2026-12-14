import { describe, expect, it, vi } from 'vitest';
import { compareFrontiers } from '../../../../../../src/domain/services/cone/recovery/FrontierDominance.ts';

const A1 = '1'.repeat(40);
const A2 = '2'.repeat(40);
const A_FORK = '3'.repeat(40);
const B1 = '4'.repeat(40);
const B2 = '5'.repeat(40);
const C1 = '6'.repeat(40);

function chainOracle(edges: readonly (readonly [string, string])[]) {
  const parents = new Map<string, string>(edges);
  return vi.fn(async (ancestor: string, descendant: string): Promise<boolean> => {
    let cur: string | undefined = descendant;
    while (cur !== undefined) {
      if (cur === ancestor) {
        return true;
      }
      cur = parents.get(cur);
    }
    return false;
  });
}

describe('compareFrontiers (strict partial-order dominance)', () => {
  it('returns identical without querying ancestry when maps have identical writer tips', async () => {
    const isAncestor = chainOracle([[A2, A1]]);
    const rel = await compareFrontiers(new Map([['alice', A1]]), new Map([['alice', A1]]), isAncestor);
    expect(rel).toBe('identical');
    expect(isAncestor).not.toHaveBeenCalled();

    const empty = await compareFrontiers(new Map(), new Map(), isAncestor);
    expect(empty).toBe('identical');
  });

  it('returns strictly-dominates when candidate advances or adds writers beyond current', async () => {
    const isAncestor = chainOracle([[A2, A1], [B2, B1]]);

    expect(await compareFrontiers(new Map([['alice', A2]]), new Map([['alice', A1]]), isAncestor)).toBe('strictly-dominates');
    expect(await compareFrontiers(new Map([['alice', A1], ['bob', B1]]), new Map([['alice', A1]]), isAncestor)).toBe('strictly-dominates');
    expect(await compareFrontiers(new Map([['alice', A2], ['bob', B2]]), new Map([['alice', A1], ['bob', B1]]), isAncestor)).toBe('strictly-dominates');
    expect(await compareFrontiers(new Map([['alice', A1]]), new Map(), isAncestor)).toBe('strictly-dominates');
  });

  it('returns strictly-dominated when current strictly dominates candidate', async () => {
    const isAncestor = chainOracle([[A2, A1], [B2, B1]]);

    expect(await compareFrontiers(new Map([['alice', A1]]), new Map([['alice', A2]]), isAncestor)).toBe('strictly-dominated');
    expect(await compareFrontiers(new Map([['alice', A1]]), new Map([['alice', A1], ['bob', B1]]), isAncestor)).toBe('strictly-dominated');
    expect(await compareFrontiers(new Map(), new Map([['alice', A1]]), isAncestor)).toBe('strictly-dominated');
  });

  it('returns incomparable when writers skew, disjoint writers exist, or chains diverge', async () => {
    const isAncestor = chainOracle([[A2, A1], [A_FORK, A1], [B2, B1]]);

    // Alice advanced in candidate while Bob advanced in current.
    expect(await compareFrontiers(
      new Map([['alice', A2], ['bob', B1]]),
      new Map([['alice', A1], ['bob', B2]]),
      isAncestor,
    )).toBe('incomparable');

    // Disjoint writers present on each side.
    expect(await compareFrontiers(
      new Map([['alice', A1], ['carol', C1]]),
      new Map([['alice', A1], ['bob', B1]]),
      isAncestor,
    )).toBe('incomparable');

    // Diverged (non-ancestor) commits for the same writer.
    expect(await compareFrontiers(
      new Map([['alice', A_FORK]]),
      new Map([['alice', A2]]),
      isAncestor,
    )).toBe('incomparable');
  });
});
