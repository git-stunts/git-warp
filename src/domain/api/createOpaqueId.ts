import type CryptoPort from '../../ports/CryptoPort.ts';

type OpaqueIdNamespace = 'tick' | 'evidence' | 'admission';
export type OpaqueIdPart = string | number;

/** Creates an opaque identity using the caller's bound crypto capability. */
export type CreateOpaqueId = (namespace: OpaqueIdNamespace, parts: readonly OpaqueIdPart[]) => Promise<string>;

/** Hashes the typed, length-prefixed components of an opaque observation identity. */
export default async function createOpaqueId(crypto: CryptoPort, namespace: OpaqueIdNamespace, parts: readonly OpaqueIdPart[]): Promise<string> {
  const digest = await crypto.hash('sha256', opaqueIdPayload(namespace, parts));
  return `${namespace}:${digest}`;
}

function opaqueIdPayload(namespace: OpaqueIdNamespace, parts: readonly OpaqueIdPart[]): string {
  return [namespace, ...parts].map(encodeOpaqueIdPart).join('');
}

function encodeOpaqueIdPart(part: OpaqueIdPart): string {
  const value = String(part);
  const type = typeof part === 'number' ? 'n' : 's';
  return `${type}${value.length}:${value}`;
}
