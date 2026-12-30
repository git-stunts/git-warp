import { describe, expect, it } from 'vitest';
import BunHttpAdapter from '../../../src/infrastructure/adapters/BunHttpAdapter.ts';
import NodeHttpAdapter from '../../../src/infrastructure/adapters/NodeHttpAdapter.ts';
import type HttpServerPort from '../../../src/ports/HttpServerPort.ts';

/** The adapter of the runtime that executes this file, so each runtime proves its own socket API. */
const RUNS_ON_BUN = typeof globalThis.Bun !== 'undefined';
const ADAPTER_NAME = RUNS_ON_BUN ? 'BunHttpAdapter' : 'NodeHttpAdapter';
function runtimeHttpAdapter(): HttpServerPort {
  return RUNS_ON_BUN ? new BunHttpAdapter() : new NodeHttpAdapter();
}

// Oracle: issue #1406. The close callback reports a finished shutdown, so an open request ends first.
describe(`close of a server with an open request (${ADAPTER_NAME})`, () => {
  it('calls back after the open request is answered', async () => {
    const events: string[] = [];
    const arrived = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const server = runtimeHttpAdapter().createServer(async () => {
      arrived.resolve();
      await answer.promise;
      events.push('answered');
      return { status: 204 };
    });
    await new Promise<void>((resolve, reject) => {
      server.listen(0, '127.0.0.1', (error) => { if (error) { reject(error); } else { resolve(); } });
    });
    // A kept-alive connection would hold a Node server open until the client drops it.
    const response = fetch(`http://127.0.0.1:${server.address()?.port}/sync`, { headers: { connection: 'close' } });
    await arrived.promise;

    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        events.push('closed');
        if (error) { reject(error); } else { resolve(); }
      });
    });
    answer.resolve();

    expect((await response).status).toBe(204);
    await closed;
    expect(events).toEqual(['answered', 'closed']);
  });
});
