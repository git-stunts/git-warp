/**
 * #1310 (Baker Street F-4 on PR #1340): the owned-references mark of a saved
 * checkpoint is a runtime-backed value with two frozen instances, like the
 * cone basis mark.
 */

import { describe, expect, it } from 'vitest';
import SavedOwnedReferenceMark from '../../../../src/domain/services/SavedOwnedReferenceMark.ts';

describe('SavedOwnedReferenceMark (#1310)', () => {
  it('has a held and an unheld frozen instance', () => {
    expect(SavedOwnedReferenceMark.HELD.holdsOwnedFacts).toBe(true);
    expect(SavedOwnedReferenceMark.NONE.holdsOwnedFacts).toBe(false);
    expect(Object.isFrozen(SavedOwnedReferenceMark.HELD)).toBe(true);
    expect(Object.isFrozen(SavedOwnedReferenceMark.NONE)).toBe(true);
    expect(SavedOwnedReferenceMark.HELD).not.toBe(SavedOwnedReferenceMark.NONE);
  });
});
