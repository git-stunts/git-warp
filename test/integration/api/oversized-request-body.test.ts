import { describe, expect, it } from 'vitest';
import BunHttpAdapter from '../../../src/infrastructure/adapters/BunHttpAdapter.ts';
import NodeHttpAdapter from '../../../src/infrastructure/adapters/NodeHttpAdapter.ts';
import type HttpServerPort from '../../../src/ports/HttpServerPort.ts';
import { postChunkedBody, postDeclaredBody, withRefusingServer } from '../../helpers/OversizedHttpBody.ts';

/** The adapter of the runtime that executes this file, so each runtime proves its own socket API. */
const RUNS_ON_BUN = typeof globalThis.Bun !== 'undefined';
const ADAPTER_NAME = RUNS_ON_BUN ? 'BunHttpAdapter' : 'NodeHttpAdapter';
function runtimeHttpAdapter(): HttpServerPort {
  return RUNS_ON_BUN ? new BunHttpAdapter() : new NodeHttpAdapter();
}

// Oracle: issue #1562. A client that sends 1.5 times the body limit reads the 413, not a reset.
describe(`an oversized request body gets its 413 through a real socket (${ADAPTER_NAME})`, () => {
  it('answers a body with a declared Content-Length', async () => {
    await withRefusingServer(runtimeHttpAdapter(), async (port) => {
      expect(await postDeclaredBody(port)).toEqual({ status: 413, body: 'Payload Too Large' });
    });
  });

  it('answers a chunked body', async () => {
    await withRefusingServer(runtimeHttpAdapter(), async (port) => {
      expect(await postChunkedBody(port)).toBe(413);
    });
  });
});
