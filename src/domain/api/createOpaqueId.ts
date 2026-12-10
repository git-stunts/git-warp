import type CryptoPort from '../../ports/CryptoPort.ts';
import type { OpaqueIdNamespace, OpaqueIdPart } from './ApiRuntimeContext.ts';

/** Hashes the typed, length-prefixed components of an opaque observation identity. */
export default async function createOpaqueId(crypto: CryptoPort, namespace: OpaqueIdNamespace, parts: readonly OpaqueIdPart[]): Promise<string> {
  const digest = await crypto.hash('sha256', opaqueIdPayload(namespace, parts));
  return `${namespace}:${digest}`;
}

function opaqueIdPayload(namespace: string, parts: readonly (string | number)[]): string {
  return [namespace, ...parts].map(encodeOpaqueIdPart).join('');
}

function encodeOpaqueIdPart(part: string | number): string {
  const value = String(part);
  const type = typeof part === 'number' ? 'n' : 's';
  return `${type}${value.length}:${value}`;
}
