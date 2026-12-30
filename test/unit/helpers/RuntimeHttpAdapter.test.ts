import { describe, expect, it } from 'vitest';
import BunHttpAdapter from '../../../src/infrastructure/adapters/BunHttpAdapter.ts';
import NodeHttpAdapter from '../../../src/infrastructure/adapters/NodeHttpAdapter.ts';
import { runtimeHttpAdapter } from '../../helpers/RuntimeHttpAdapter.ts';

describe('runtimeHttpAdapter', () => {
  it('selects the Bun adapter when the runtime reports a Bun version', () => {
    expect(runtimeHttpAdapter({ bun: '1.2.23' })).toBeInstanceOf(BunHttpAdapter);
  });

  it('selects the Node adapter when the runtime reports no Bun version', () => {
    expect(runtimeHttpAdapter({})).toBeInstanceOf(NodeHttpAdapter);
  });
});
