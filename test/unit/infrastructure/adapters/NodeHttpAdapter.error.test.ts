import { describe, it, expect, vi, afterEach } from 'vitest';
import NodeHttpAdapter from '../../../../src/infrastructure/adapters/NodeHttpAdapter.ts';
import HttpServerPort, { type HttpServerHandle } from '../../../../src/ports/HttpServerPort.ts';

type RequestHandler = Parameters<NodeHttpAdapter['createServer']>[0];
type AdapterOptions = ConstructorParameters<typeof NodeHttpAdapter>[0];

const MEBIBYTE = 1024 * 1024;

/** The `code` of a Node system error; undefined when the value has no string code. */
function systemErrorCode(value: Error | null | undefined): string | undefined {
  return value instanceof Error && 'code' in value && typeof value.code === 'string' ? value.code : undefined;
}

describe('NodeHttpAdapter error paths', () => {
  const servers: HttpServerHandle[] = [];

  afterEach(async () => {
    // Close all servers opened during the test
    for (const s of servers) {
      await new Promise((resolve) => {
        s.close(resolve);
      });
    }
    servers.length = 0;
  });

  /**
   * Helper: starts a server with the given handler on a random port
   * and returns the base URL.
   */
  async function startServer(handler: RequestHandler, options: AdapterOptions = {}): Promise<string> {
    const adapter = new NodeHttpAdapter(options);
    const server = adapter.createServer(handler);
    servers.push(server);

    await ((new Promise((resolve, reject) => {
      server.listen(0, '127.0.0.1', ( err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    })) as Promise<void>);

    const addr = server.address() as { port: number };
    return `http://127.0.0.1:${addr.port}`;
  }

  it('extends HttpServerPort', () => {
    const adapter = new NodeHttpAdapter();
    expect(adapter).toBeInstanceOf(HttpServerPort);
  });

  it('returns 500 when handler throws', async () => {
    const logger = { error: vi.fn() };
    const base = await startServer(
      async () => {
        throw new Error('handler boom');
      },
      { logger },
    );

    const res = await fetch(`${base}/sync`, {
      method: 'POST',
      body: '{}',
    });

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('Internal Server Error');
    expect(logger.error).toHaveBeenCalled();
    const firstCall = logger.error.mock.calls[0];
    expect(firstCall).toBeDefined();
    expect(firstCall?.[0]).toContain('dispatch error');
  });

  it('returns 500 with default noop logger when handler throws', async () => {
    const base = await startServer(async () => {
      throw new Error('silent boom');
    });

    const res = await fetch(`${base}/test`, { method: 'GET' });

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('Internal Server Error');
  });

  // Oracle: the server reads and discards the rest of an oversized body, so
  // the client always receives the 413 response and never a socket error.
  it('returns 413 when request body exceeds 10MB limit', async () => {
    const handler = vi.fn(async () => ({ status: 200, body: 'ok' }));
    const base = await startServer(handler);

    const res = await fetch(`${base}/upload`, {
      method: 'POST',
      body: Buffer.alloc(11 * MEBIBYTE, 'x'),
    });

    expect(res.status).toBe(413);
    expect(await res.text()).toBe('Payload Too Large');
    expect(handler).not.toHaveBeenCalled();
  });

  // Oracle: a body larger than the limit plus the discard bound is not read to
  // its end; the server closes the connection, so the client gets no response.
  it('closes the connection when the body exceeds the discard bound', async () => {
    const handler = vi.fn(async () => ({ status: 200, body: 'ok' }));
    const base = await startServer(handler);

    const request = fetch(`${base}/upload`, {
      method: 'POST',
      body: Buffer.alloc(21 * MEBIBYTE, 'x'),
    });

    await expect(request).rejects.toThrow(TypeError);
    expect(handler).not.toHaveBeenCalled();
  });

  it('handles successful request/response cycle', async () => {
    const base = await startServer(async (req) => ({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: req.method, url: req.url }),
    }));

    const res = await fetch(`${base}/info`);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.method).toBe('GET');
    expect(json.url).toBe('/info');
  });

  it('listen callback receives error when port is in use', async () => {
    const adapter1 = new NodeHttpAdapter();
    const server1 = adapter1.createServer(async () => ({
      status: 200,
      body: 'ok',
    }));
    servers.push(server1);

    // Bind to a random port
    await ((new Promise((resolve, reject) => {
      server1.listen(0, '127.0.0.1', ( err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    })) as Promise<void>);

    const port = (server1.address() as { port: number }).port;

    // Try to bind a second server to the same port
    const adapter2 = new NodeHttpAdapter();
    const server2 = adapter2.createServer(async () => ({
      status: 200,
      body: 'ok',
    }));
    servers.push(server2);

    const err = await new Promise<Error | null | undefined>((resolve) => {
      server2.listen(port, '127.0.0.1', (listenErr) => {
        resolve(listenErr);
      });
    });

    expect(err).toBeInstanceOf(Error);
    expect(systemErrorCode(err)).toBe('EADDRINUSE');
  });

  it('listen accepts host as callback (2-arg form)', async () => {
    const adapter = new NodeHttpAdapter();
    const server = adapter.createServer(async () => ({
      status: 200,
      body: 'ok',
    }));
    servers.push(server);

    // listen(port, callback) — host argument is a function
    await ((new Promise((resolve, reject) => {
      server.listen(0, ( err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    })) as Promise<void>);

    const addr = server.address() as { port: number };
    expect(addr.port).toBeGreaterThan(0);
  });
});
