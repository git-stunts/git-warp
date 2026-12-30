import BunHttpAdapter from '../../src/infrastructure/adapters/BunHttpAdapter.ts';
import NodeHttpAdapter from '../../src/infrastructure/adapters/NodeHttpAdapter.ts';
import type HttpServerPort from '../../src/ports/HttpServerPort.ts';

/**
 * Creates the HTTP adapter of the runtime that `versions` describes, so a test
 * that passes `process.versions` proves the socket API of its own runtime.
 */
export function runtimeHttpAdapter(versions: { readonly [name: string]: string | undefined }): HttpServerPort {
  if (versions['bun'] === undefined) {
    return new NodeHttpAdapter();
  }
  return new BunHttpAdapter();
}
