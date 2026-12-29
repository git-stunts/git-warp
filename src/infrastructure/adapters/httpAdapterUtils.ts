/**
 * Shared utilities for HTTP server adapters.
 *
 * Extracted from NodeHttpAdapter, BunHttpAdapter, and DenoHttpAdapter
 * to eliminate duplicated constants and body-reading logic (B135).
 *
 * @module infrastructure/adapters/httpAdapterUtils
 * @private
 */

import WarpError from '../../domain/errors/WarpError.ts';
import { HttpRequest } from '../../ports/HttpServerPort.ts';

/**
 * Error thrown when a request body exceeds the size limit.
 */
export class PayloadTooLargeError extends WarpError {
  readonly status: number;

  constructor(totalBytes: number) {
    super('Payload Too Large', 'E_PAYLOAD_TOO_LARGE', { context: { totalBytes } });
    this.status = 413;
  }
}

/** Absolute streaming body limit (10 MB). */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

/**
 * How many bytes past `MAX_BODY_BYTES` a server reads and discards before it
 * answers 413. A client that is still sending its body when the server closes
 * the connection gets a socket reset instead of the 413, so the server reads
 * the rest of a moderately oversized body first.
 */
export const MAX_DISCARDED_BODY_BYTES = MAX_BODY_BYTES;

/**
 * Reads a ReadableStream body with a byte-count limit. It never buffers more
 * than `MAX_BODY_BYTES`. An oversized body is read to its end and discarded,
 * up to `MAX_DISCARDED_BODY_BYTES` more, so the 413 response reaches the
 * client (#1562). A longer body is cancelled there, and its client can still
 * see a reset.
 *
 * `kept` is the only place that holds body chunks. A caller that passes its own
 * empty list can read what the server holds while the body streams.
 *
 * Used by BunHttpAdapter and DenoHttpAdapter (which receive Web ReadableStream bodies).
 * NodeHttpAdapter uses its own Node.js stream-based body reading.
 */
export async function readStreamBody(
  bodyStream: ReadableStream<Uint8Array>,
  kept: Uint8Array[] = [],
): Promise<Uint8Array | undefined> {
  const reader = bodyStream.getReader();
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) {
      break;
    }
    const chunk = result.value;
    total += chunk.byteLength;
    if (total > MAX_BODY_BYTES + MAX_DISCARDED_BODY_BYTES) {
      await reader.cancel();
      throw new PayloadTooLargeError(total);
    }
    retainWithinLimit(kept, chunk, total);
  }
  return assembleChunks(kept, total);
}

/**
 * Keeps `chunk` while the body of `total` bytes is within the limit, and drops
 * every kept chunk once it is not.
 */
function retainWithinLimit(kept: Uint8Array[], chunk: Uint8Array, total: number): void {
  kept.push(chunk);
  if (total > MAX_BODY_BYTES) { kept.length = 0; }
}

/**
 * Assembles an array of Uint8Array chunks into a single Uint8Array.
 * Refuses a body of `total` bytes over the limit, whose chunks were dropped.
 */
function assembleChunks(chunks: Uint8Array[], total: number): Uint8Array | undefined {
  if (total > MAX_BODY_BYTES) {
    throw new PayloadTooLargeError(total);
  }
  if (total === 0) {
    return undefined;
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** No-op logger matching the `{ error(...) }` interface. */
export const noopLogger: { error(...args: unknown[]): void } = { error() {} };

// ── Shared error response bodies ────────────────────────────────────────────

export const ERROR_BODY = 'Internal Server Error';
export const ERROR_BODY_BYTES = new TextEncoder().encode(ERROR_BODY);
export const ERROR_BODY_LENGTH = String(ERROR_BODY_BYTES.byteLength);

export const PAYLOAD_TOO_LARGE_BODY = 'Payload Too Large';
export const PAYLOAD_TOO_LARGE_BYTES = new TextEncoder().encode(PAYLOAD_TOO_LARGE_BODY);
export const PAYLOAD_TOO_LARGE_LENGTH = String(PAYLOAD_TOO_LARGE_BYTES.byteLength);

// ── Shared request conversion ───────────────────────────────────────────────

/**
 * Converts a Web API Request into the HttpRequest instance expected by
 * HttpServerPort request handlers.
 *
 * Used by both BunHttpAdapter and DenoHttpAdapter. `peerAddress` is the
 * socket peer the runtime reports; headers never supply it.
 */
export async function toPortRequest(request: Request, peerAddress: string | undefined): Promise<HttpRequest> {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });

  const body = await readRequestBody(request, headers);

  const parsedUrl = new URL(request.url);
  return new HttpRequest({
    method: request.method,
    url: parsedUrl.pathname + parsedUrl.search,
    headers,
    body,
    peerAddress: peerAddress === undefined || peerAddress.length === 0 ? undefined : peerAddress,
  });
}

/**
 * Checks the Content-Length header and throws if it exceeds `limit`.
 */
function enforceContentLengthLimit(headers: Record<string, string>, limit: number): void {
  const cl = headers['content-length'];
  if (cl !== undefined && Number(cl) > limit) {
    throw new PayloadTooLargeError(Number(cl));
  }
}

/**
 * Reads the request body if the method allows one. A declared length that is
 * over the limit, but inside the part a server discards, is refused only after
 * the body is read, for the same reason as in `readStreamBody`. A longer
 * declared body is refused unread.
 */
async function readRequestBody(
  request: Request,
  headers: Record<string, string>,
): Promise<Uint8Array | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return undefined;
  }
  enforceContentLengthLimit(headers, MAX_BODY_BYTES + MAX_DISCARDED_BODY_BYTES);
  const body = request.body ? await readStreamBody(request.body) : undefined;
  enforceContentLengthLimit(headers, MAX_BODY_BYTES);
  return body;
}
