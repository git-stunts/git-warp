import { connect, type Socket } from 'node:net';
import type HttpServerPort from '../../src/ports/HttpServerPort.ts';

/** 1.5 times the 10 MiB request body limit: over the limit, and inside the part a server reads and discards. */
export const OVERSIZED_BODY_BYTES = 15 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

/** Serves a handler that no oversized request may reach, for the duration of `use`. */
export async function withRefusingServer(adapter: HttpServerPort, use: (port: number) => Promise<void>): Promise<void> {
  const server = adapter.createServer(() => Promise.resolve({ status: 204 }));
  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', (error) => { if (error) { reject(error); } else { resolve(); } });
  });
  try {
    await use(server.address()?.port ?? 0);
  } finally {
    await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  }
}

/** Posts the body from memory, so the client declares its Content-Length, and reads the whole answer. */
export async function postDeclaredBody(port: number): Promise<{ readonly status: number; readonly body: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/sync`, { method: 'POST', body: new Uint8Array(OVERSIZED_BODY_BYTES) });
  return { status: response.status, body: await response.text() };
}

function write(socket: Socket, bytes: string | Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(bytes, (error) => { if (error) { reject(error); } else { resolve(); } });
  });
}

/**
 * Posts the body chunked over a plain socket and resolves the response status.
 * Every write must succeed, so a server that resets the connection while the
 * client still sends its body rejects here.
 */
export async function postChunkedBody(port: number): Promise<number> {
  const socket = connect(port, '127.0.0.1');
  let answer = '';
  const closed = new Promise<void>((resolve, reject) => {
    socket.on('data', (bytes) => { answer += bytes.toString(); });
    socket.on('error', reject);
    socket.on('close', () => { resolve(); });
  });
  const sent = (async (): Promise<void> => {
    await write(socket, 'POST /sync HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n');
    for (let offset = 0; offset < OVERSIZED_BODY_BYTES; offset += CHUNK_BYTES) {
      await write(socket, `${CHUNK_BYTES.toString(16)}\r\n`);
      await write(socket, new Uint8Array(CHUNK_BYTES));
      await write(socket, '\r\n');
    }
    await write(socket, '0\r\n\r\n');
  })();
  await Promise.all([sent, closed]);
  return Number(/^HTTP\/1\.1 (?<status>\d{3}) /u.exec(answer)?.groups?.['status']);
}
