import { describe, it, expect } from 'vitest';
import RefPort, { type RefTargetsOptions } from '../../../src/ports/RefPort.ts';

describe('RefPort', () => {
  it('abstract methods are not callable on base prototype', () => {
    expect(RefPort.prototype.updateRef).toBeUndefined();
    expect(RefPort.prototype.readRef).toBeUndefined();
    expect(RefPort.prototype.deleteRef).toBeUndefined();
    expect(RefPort.prototype.listRefs).toBeUndefined();
    expect(RefPort.prototype.readRefTargets).toBeUndefined();
    expect(RefPort.prototype.compareAndSwapRef).toBeUndefined();
  });

  it('concrete subclass satisfies the contract', async () => {
    class TestRef extends RefPort {
      async updateRef(_ref: string, _oid: string) { /* no-op */ }
      async readRef(_ref: string) { return 'abc123'; }
      async deleteRef(_ref: string) { /* no-op */ }
      async listRefs(_prefix: string) { return ['refs/heads/main']; }
      async readRefTargets(_prefix: string, _options?: RefTargetsOptions) { return new Map([['refs/heads/main', 'abc123']]); }
      async compareAndSwapRef(_ref: string, _newOid: string, _expectedOid: string | null) { /* no-op */ }
    }
    const ref = new TestRef();
    expect(ref).toBeInstanceOf(RefPort);
    expect(await ref.readRef('refs/heads/main')).toBe('abc123');
    expect(await ref.readRefTargets('refs/heads/', { maxEntries: 1 })).toEqual(new Map([['refs/heads/main', 'abc123']]));
  });
});
