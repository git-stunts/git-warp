import { describe, expect, it } from 'vitest';
import { runtimeHttpAdapter } from '../../helpers/RuntimeHttpAdapter.ts';

/** The adapter of the runtime that executes this file, so each runtime proves its own socket API. */
const ADAPTER = runtimeHttpAdapter(process.versions);

// Oracle: issue #1406. The close callback reports a finished shutdown, so an open request ends first.
describe(`close of a server with an open request (${ADAPTER.constructor.name})`, () => {
  it('calls back after the open request is answered', async () => {
    const events: string[] = [];
    const arrived = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const server = ADAPTER.createServer(async () => {
      arrived.resolve();
      await answer.promise;
      events.push('answered');
      return { status: 204 };
    });
    const listening = Promise.withResolvers<Error | null | undefined>();
    server.listen(0, '127.0.0.1', (error) => { listening.resolve(error); });
    expect(await listening.promise).toBeFalsy();
    // A kept-alive connection would hold a Node server open until the client drops it.
    const response = fetch(`http://127.0.0.1:${server.address()?.port}/sync`, { headers: { connection: 'close' } });
    await arrived.promise;

    const closed = Promise.withResolvers<Error | undefined>();
    server.close((error) => {
      events.push('closed');
      closed.resolve(error);
    });
    answer.resolve();

    expect((await response).status).toBe(204);
    expect(await closed.promise).toBeUndefined();
    expect(events).toEqual(['answered', 'closed']);
  });
});
