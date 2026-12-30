import { requireCommitMessageCodec } from '../services/codec/CommitMessageCodecRequirement.ts';
import RuntimeHostPortContract from './RuntimeHostPortContract.ts';
import type ClockPort from '../../ports/ClockPort.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type CommitMessageCodecPort from '../../ports/CommitMessageCodecPort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type OperationPolicyPort from '../../ports/OperationPolicyPort.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import type SyncHttpClientPort from '../../ports/SyncHttpClientPort.ts';
import type TrustCryptoPort from '../../ports/TrustCryptoPort.ts';
import type RuntimeStorageProviderPort from '../../ports/RuntimeStorageProviderPort.ts';
import type { NormalizedTrustConfig } from '../runtimeHelpers.ts';

export type CommitMessageCodecResolver = () => CommitMessageCodecPort | Promise<CommitMessageCodecPort>;
export type RuntimeHostCodecResolver = () => CodecPort | Promise<CodecPort>;
export type RuntimeHostCryptoResolver = () => CryptoPort | Promise<CryptoPort>;
export type RuntimeHostTrustCryptoResolver = () => TrustCryptoPort | Promise<TrustCryptoPort>;
export type RuntimeHostRandomResolver = () => RandomPort | Promise<RandomPort>;
export type RuntimeHostClockResolver = () => ClockPort | Promise<ClockPort>;
export type RuntimeHostSyncHttpClientResolver = () => SyncHttpClientPort | Promise<SyncHttpClientPort>;
export type RuntimeHostOperationPolicyResolver = () => OperationPolicyPort | Promise<OperationPolicyPort>;
let runtimeHostCommitMessageCodecResolver: CommitMessageCodecResolver | null = null;
let runtimeHostCodecResolver: RuntimeHostCodecResolver | null = null;
let runtimeHostCryptoResolver: RuntimeHostCryptoResolver | null = null;
let runtimeHostTrustCryptoResolver: RuntimeHostTrustCryptoResolver | null = null;
let runtimeHostRandomResolver: RuntimeHostRandomResolver | null = null;
let runtimeHostClockResolver: RuntimeHostClockResolver | null = null;
let runtimeHostSyncHttpClientResolver: RuntimeHostSyncHttpClientResolver | null = null;
let runtimeHostOperationPolicyResolver: RuntimeHostOperationPolicyResolver | null = null;

export function installRuntimeHostCommitMessageCodecResolver(
  resolver: CommitMessageCodecResolver,
): void {
  runtimeHostCommitMessageCodecResolver = resolver;
}

export function installRuntimeHostCodecResolver(resolver: RuntimeHostCodecResolver): void {
  runtimeHostCodecResolver = resolver;
}

export function installRuntimeHostCryptoResolver(resolver: RuntimeHostCryptoResolver): void {
  runtimeHostCryptoResolver = resolver;
}

export function installRuntimeHostTrustCryptoResolver(resolver: RuntimeHostTrustCryptoResolver): void {
  runtimeHostTrustCryptoResolver = resolver;
}

export function installRuntimeHostRandomResolver(resolver: RuntimeHostRandomResolver): void {
  runtimeHostRandomResolver = resolver;
}

export function installRuntimeHostClockResolver(resolver: RuntimeHostClockResolver): void {
  runtimeHostClockResolver = resolver;
}

export function installRuntimeHostSyncHttpClientResolver(resolver: RuntimeHostSyncHttpClientResolver): void {
  runtimeHostSyncHttpClientResolver = resolver;
}

export function installRuntimeHostOperationPolicyResolver(resolver: RuntimeHostOperationPolicyResolver): void {
  runtimeHostOperationPolicyResolver = resolver;
}

const COMMIT_MESSAGE_CODEC = new RuntimeHostPortContract<CommitMessageCodecPort>({
  port: 'commitMessageCodec',
  code: 'E_MESSAGE_CODEC_REQUIRED',
  absent: 'commitMessageCodec is required at the runtime boundary',
  methods: ['encodePatch', 'decodePatch', 'encodeCheckpoint', 'decodeCheckpoint', 'encodeAnchor', 'decodeAnchor', 'detectKind'],
});
const CODEC = new RuntimeHostPortContract<CodecPort>({
  port: 'codec',
  code: 'E_CODEC_REQUIRED',
  absent: 'codec is required at the runtime boundary',
  methods: ['encode', 'decode', 'decodeWithin'],
});
const CRYPTO = new RuntimeHostPortContract<CryptoPort>({
  port: 'crypto',
  code: 'E_CRYPTO_REQUIRED',
  absent: 'crypto is required at the runtime boundary',
  methods: ['hash', 'hmac', 'timingSafeEqual'],
});
const RANDOM = new RuntimeHostPortContract<RandomPort>({
  port: 'random',
  code: 'E_RANDOM_REQUIRED',
  absent: 'random is required at the runtime boundary: pass a RandomPort as `random` (HostRandomAdapter for host entropy) or install the default runtime ports',
  methods: ['randomBytes'],
});
const CLOCK = new RuntimeHostPortContract<ClockPort>({
  port: 'clock',
  code: 'E_CLOCK_REQUIRED',
  absent: 'clock is required at the runtime boundary: pass a ClockPort as `clock` (HostClockAdapter for the host wall clock) or install the default runtime ports',
  methods: ['nowMs'],
});
const TRUST_CRYPTO = new RuntimeHostPortContract<TrustCryptoPort>({
  port: 'trustCrypto',
  code: 'E_TRUST_CRYPTO_REQUIRED',
  absent: 'trustCrypto is required when trust mode is enabled',
  methods: ['verifySignature', 'computeKeyFingerprint'],
});
const SYNC_HTTP_CLIENT = new RuntimeHostPortContract<SyncHttpClientPort>({
  port: 'httpClient',
  code: 'E_SYNC_HTTP_CLIENT_REQUIRED',
  absent: 'the installed httpClient resolver returned no client',
  methods: ['exchange'],
});
const OPERATION_POLICY = new RuntimeHostPortContract<OperationPolicyPort>({
  port: 'operationPolicy',
  code: 'E_SYNC_OPERATION_POLICY_REQUIRED',
  absent: 'the installed operationPolicy resolver returned no policy',
  methods: ['execute', 'stream'],
});
const RUNTIME_STORAGE = new RuntimeHostPortContract<RuntimeStorageProviderPort>({
  port: 'runtimeStorage',
  code: 'E_RUNTIME_STORAGE_REQUIRED',
  absent: 'runtime storage is required at the runtime boundary',
  methods: ['createRuntimeStorageServices'],
});

export async function resolveConfiguredCommitMessageCodec(
  commitMessageCodec: CommitMessageCodecPort | undefined,
): Promise<CommitMessageCodecPort> {
  const resolved = commitMessageCodec === undefined
    ? await runtimeHostCommitMessageCodecResolver?.()
    : commitMessageCodec;
  return COMMIT_MESSAGE_CODEC.require(requireCommitMessageCodec(resolved));
}

export async function resolveConfiguredCodec(codec: CodecPort | undefined): Promise<CodecPort> {
  return CODEC.require(codec === undefined ? await runtimeHostCodecResolver?.() : codec);
}

export async function resolveConfiguredCrypto(crypto: CryptoPort | undefined): Promise<CryptoPort> {
  return CRYPTO.require(crypto === undefined ? await runtimeHostCryptoResolver?.() : crypto);
}

export async function resolveConfiguredRandom(random: RandomPort | undefined): Promise<RandomPort> {
  return RANDOM.require(random === undefined ? await runtimeHostRandomResolver?.() : random);
}

export async function resolveConfiguredClock(clock: ClockPort | undefined): Promise<ClockPort> {
  return CLOCK.require(clock === undefined ? await runtimeHostClockResolver?.() : clock);
}

export async function resolveConfiguredTrustCrypto(
  trustCrypto: TrustCryptoPort | undefined,
  normalizedTrust: NormalizedTrustConfig,
): Promise<TrustCryptoPort | undefined> {
  if (trustCrypto !== undefined) {
    return TRUST_CRYPTO.require(trustCrypto);
  }
  if (normalizedTrust.mode === 'off') {
    return undefined;
  }
  return TRUST_CRYPTO.require(await runtimeHostTrustCryptoResolver?.());
}

/** A runtime opens without a sync HTTP client; an HTTP sync then fails with `E_SYNC_HTTP_CLIENT_REQUIRED`. */
export async function resolveConfiguredSyncHttpClient(
  httpClient: SyncHttpClientPort | undefined,
): Promise<SyncHttpClientPort | undefined> {
  if (httpClient !== undefined && httpClient !== null) {
    return SYNC_HTTP_CLIENT.require(httpClient);
  }
  if (runtimeHostSyncHttpClientResolver === null) {
    return undefined;
  }
  return SYNC_HTTP_CLIENT.require(await runtimeHostSyncHttpClientResolver());
}

/** A runtime opens without an operation policy; a sync then fails with `E_SYNC_OPERATION_POLICY_REQUIRED`. */
export async function resolveConfiguredOperationPolicy(
  operationPolicy: OperationPolicyPort | undefined,
): Promise<OperationPolicyPort | undefined> {
  if (operationPolicy !== undefined && operationPolicy !== null) {
    return OPERATION_POLICY.require(operationPolicy);
  }
  if (runtimeHostOperationPolicyResolver === null) {
    return undefined;
  }
  return OPERATION_POLICY.require(await runtimeHostOperationPolicyResolver());
}

export async function resolveConfiguredRuntimeStorage(
  runtimeStorage: RuntimeStorageProviderPort | null | undefined,
): Promise<RuntimeStorageProviderPort> {
  return await Promise.resolve(RUNTIME_STORAGE.require(runtimeStorage));
}
