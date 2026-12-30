import { describe, it, expect } from 'vitest';
import {
  readStreamBody,
  toPortRequest,
  MAX_BODY_BYTES,
  ERROR_BODY,
  ERROR_BODY_BYTES,
  ERROR_BODY_LENGTH,
  PAYLOAD_TOO_LARGE_BODY,
  PAYLOAD_TOO_LARGE_BYTES,
  PAYLOAD_TOO_LARGE_LENGTH,
  noopLogger,
} from '../../../../src/infrastructure/adapters/httpAdapterUtils.ts';

// ── helpers ──────────────────────────────────────────────────────────────────

/** Build a ReadableStream from an array of Uint8Array chunks. */
function streamFrom(/** @type {Uint8Array[]} */ chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

// ── readStreamBody ───────────────────────────────────────────────────────────

describe('readStreamBody', () => {
  it('returns undefined for an empty stream', async () => {
    const result = await readStreamBody(streamFrom([]));
    expect(result).toBeUndefined();
  });

  it('concatenates a single chunk', async () => {
    const data = new Uint8Array([1, 2, 3]);
    const result = await readStreamBody(streamFrom([data]));
    expect(result).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('concatenates multiple chunks', async () => {
    const a = new Uint8Array([10, 20]);
    const b = new Uint8Array([30, 40, 50]);
    const result = await readStreamBody(streamFrom([a, b]));
    expect(result).toEqual(new Uint8Array([10, 20, 30, 40, 50]));
  });

  it('throws 413 when total exceeds MAX_BODY_BYTES', async () => {
    // Stream two chunks that together exceed the limit.
    const big = new Uint8Array(MAX_BODY_BYTES);
    const extra = new Uint8Array([1]);
    await expect(readStreamBody(streamFrom([big, extra])))
      .rejects.toMatchObject({ message: 'Payload Too Large', status: 413 });
  });

  it('returns Uint8Array, not Buffer', async () => {
    const result = await readStreamBody(streamFrom([new Uint8Array([0])]));
    expect(result).toBeInstanceOf(Uint8Array);
    // Ensure it's a plain Uint8Array, not a Buffer subclass.
    expect(Object.getPrototypeOf(result)).toBe(Uint8Array.prototype);
  });
});

// ── toPortRequest ────────────────────────────────────────────────────────────

describe('toPortRequest', () => {
  it('passes the transport peer address through to the port request', async () => {
    const req = new Request('http://localhost:3000/sync', {
      method: 'POST',
      body: 'x',
      headers: { 'x-forwarded-for': '198.51.100.99' },
    });
    const result = await toPortRequest(req, '203.0.113.5');
    expect(result.peerAddress).toBe('203.0.113.5');
  });

  it('leaves the peer address undefined when the transport reports none', async () => {
    const req = new Request('http://localhost:3000/sync', { method: 'GET' });
    const result = await toPortRequest(req, undefined);
    expect(result.peerAddress).toBeUndefined();
  });

  it('converts a GET request with no body', async () => {
    const req = new Request('http://localhost:3000/foo?bar=1', { method: 'GET' });
    const result = await toPortRequest(req, undefined);
    expect(result.method).toBe('GET');
    expect(result.url).toBe('/foo?bar=1');
    expect(result.body).toBeUndefined();
  });

  it('converts a POST request with a body', async () => {
    const payload = JSON.stringify({ hello: 'world' });
    const req = new Request('http://localhost:3000/api', {
      method: 'POST',
      body: payload,
      headers: { 'content-type': 'application/json' },
    });
    const result = await toPortRequest(req, undefined);
    expect(result.method).toBe('POST');
    expect(result.url).toBe('/api');
    expect(result.body).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(result.body)).toBe(payload);
    expect(result.headers['content-type']).toBe('application/json');
  });

  it('rejects POST when content-length exceeds limit', async () => {
    const req = new Request('http://localhost:3000/api', {
      method: 'POST',
      body: 'x',
      headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
    });
    await expect(toPortRequest(req, undefined))
      .rejects.toMatchObject({ message: 'Payload Too Large', status: 413 });
  });

  it('skips body reading for HEAD requests', async () => {
    const req = new Request('http://localhost:3000/', { method: 'HEAD' });
    const result = await toPortRequest(req, undefined);
    expect(result.body).toBeUndefined();
  });
});

// ── constants ────────────────────────────────────────────────────────────────

describe('shared constants', () => {
  it('MAX_BODY_BYTES is 10 MB', () => {
    expect(MAX_BODY_BYTES).toBe(10 * 1024 * 1024);
  });

  it('error body constants are consistent', () => {
    expect(ERROR_BODY).toBe('Internal Server Error');
    expect(new TextDecoder().decode(ERROR_BODY_BYTES)).toBe(ERROR_BODY);
    expect(ERROR_BODY_LENGTH).toBe(String(ERROR_BODY_BYTES.byteLength));
  });

  it('payload-too-large constants are consistent', () => {
    expect(PAYLOAD_TOO_LARGE_BODY).toBe('Payload Too Large');
    expect(new TextDecoder().decode(PAYLOAD_TOO_LARGE_BYTES)).toBe(PAYLOAD_TOO_LARGE_BODY);
    expect(PAYLOAD_TOO_LARGE_LENGTH).toBe(String(PAYLOAD_TOO_LARGE_BYTES.byteLength));
  });

  it('noopLogger.error is a no-op', () => {
    expect(() => { noopLogger.error(); }).not.toThrow();
  });
});

// ── oversized bodies (#1562) ─────────────────────────────────────────────────

const BODY_CHUNK = new Uint8Array(MAX_BODY_BYTES / 4);
const PAYLOAD_TOO_LARGE = { code: 'E_PAYLOAD_TOO_LARGE', status: 413 };

/** A pull-only body of `chunkCount` quarter-limit chunks that records how the server read it. */
class OversizedBody {
  pulledBytes = 0;
  ended = false;
  cancelled = false;
  readonly stream: ReadableStream<Uint8Array>;

  constructor(chunkCount: number, onPull: () => void = () => {}) {
    let sent = 0;
    this.stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        onPull();
        if (sent === chunkCount) { this.ended = true; controller.close(); return; }
        sent += 1;
        this.pulledBytes += BODY_CHUNK.byteLength;
        controller.enqueue(BODY_CHUNK);
      },
      cancel: () => { this.cancelled = true; },
    }, { highWaterMark: 0 });
  }

  request(headers: Record<string, string>): Request {
    // Node requires `duplex` for a stream body; the DOM RequestInit type does not name it.
    const init = { method: 'POST', body: this.stream, headers, duplex: 'half' };
    return new Request('http://localhost:3000/sync', init);
  }
}

describe('an oversized body is read to its end before the 413 (#1562)', () => {
  it.each([
    { name: '1.5 times the limit', chunkCount: 6 },
    { name: 'twice the limit', chunkCount: 8 },
  ])('reads and discards a streamed body of $name', async ({ chunkCount }) => {
    const body = new OversizedBody(chunkCount);

    await expect(readStreamBody(body.stream)).rejects.toMatchObject(PAYLOAD_TOO_LARGE);

    expect({ ended: body.ended, cancelled: body.cancelled }).toEqual({ ended: true, cancelled: false });
  });

  it('holds at most the limit while it reads twice the limit, and nothing at the end', async () => {
    const kept: Uint8Array[] = [];
    const heldBytes = (): number => kept.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const heldAtPull: number[] = [];
    const body = new OversizedBody(8, () => { heldAtPull.push(heldBytes()); });

    await expect(readStreamBody(body.stream, kept)).rejects.toMatchObject(PAYLOAD_TOO_LARGE);

    expect({ mostHeld: Math.max(...heldAtPull), heldAtEnd: heldBytes(), pulledBytes: body.pulledBytes })
      .toEqual({ mostHeld: MAX_BODY_BYTES, heldAtEnd: 0, pulledBytes: 2 * MAX_BODY_BYTES });
  });

  it('stops one chunk past twice the limit and cancels the body', async () => {
    const body = new OversizedBody(1024);

    await expect(readStreamBody(body.stream)).rejects.toMatchObject(PAYLOAD_TOO_LARGE);

    expect({ pulledBytes: body.pulledBytes, cancelled: body.cancelled })
      .toEqual({ pulledBytes: 2 * MAX_BODY_BYTES + BODY_CHUNK.byteLength, cancelled: true });
  });

  it('reads and discards a body whose Content-Length declares 1.5 times the limit', async () => {
    const body = new OversizedBody(6);

    await expect(toPortRequest(body.request({ 'content-length': String(1.5 * MAX_BODY_BYTES) }), undefined))
      .rejects.toMatchObject(PAYLOAD_TOO_LARGE);

    expect(body.ended).toBe(true);
  });

  it('refuses a body whose Content-Length is over twice the limit without reading it', async () => {
    const body = new OversizedBody(1024);

    await expect(toPortRequest(body.request({ 'content-length': String(2 * MAX_BODY_BYTES + 1) }), undefined))
      .rejects.toMatchObject(PAYLOAD_TOO_LARGE);

    expect(body.pulledBytes).toBe(0);
  });

  it('refuses an oversized Content-Length on a request that carries no body', async () => {
    const request = new Request('http://localhost:3000/sync', {
      method: 'POST', headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
    });

    await expect(toPortRequest(request, undefined)).rejects.toMatchObject(PAYLOAD_TOO_LARGE);
  });
});
