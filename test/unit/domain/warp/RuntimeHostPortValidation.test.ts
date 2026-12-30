import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getDefaultRuntimeHostNodePorts } from '../../../../src/application/RuntimeHostNodeDefaults.ts';
import type { NormalizedTrustConfig } from '../../../../src/domain/runtimeHelpers.ts';
import { openRuntimeHostProduct } from '../../../../src/domain/warp/RuntimeHostProduct.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import ManualClock from '../../../helpers/ManualClock.ts';
import MemoryRuntimeStorageAdapter from '../../../helpers/MemoryRuntimeStorageAdapter.ts';

type Resolvers = typeof import('../../../../src/domain/warp/RuntimeHostPortResolvers.ts');

const TRUST_OFF: NormalizedTrustConfig = { mode: 'off', pin: null };
const TRUST_ENFORCE: NormalizedTrustConfig = { mode: 'enforce', pin: null };
const PORTS = getDefaultRuntimeHostNodePorts();

/** One runtime port: how it is resolved and installed, and what the boundary requires of it. */
const PORT_CASES = [
  {
    port: 'codec', code: 'E_CODEC_REQUIRED', valid: PORTS.codec, methods: ['encode', 'decode', 'decodeWithin'],
    resolver: (r: Resolvers) => r.resolveConfiguredCodec, installer: (r: Resolvers) => r.installRuntimeHostCodecResolver,
  },
  {
    port: 'crypto', code: 'E_CRYPTO_REQUIRED', valid: PORTS.crypto, methods: ['hash', 'hmac', 'timingSafeEqual'],
    resolver: (r: Resolvers) => r.resolveConfiguredCrypto, installer: (r: Resolvers) => r.installRuntimeHostCryptoResolver,
  },
  {
    port: 'random', code: 'E_RANDOM_REQUIRED', valid: PORTS.random, methods: ['randomBytes'],
    resolver: (r: Resolvers) => r.resolveConfiguredRandom, installer: (r: Resolvers) => r.installRuntimeHostRandomResolver,
  },
  {
    port: 'clock', code: 'E_CLOCK_REQUIRED', valid: PORTS.clock, methods: ['nowMs'],
    resolver: (r: Resolvers) => r.resolveConfiguredClock, installer: (r: Resolvers) => r.installRuntimeHostClockResolver,
  },
  {
    port: 'trustCrypto', code: 'E_TRUST_CRYPTO_REQUIRED', valid: PORTS.trustCrypto,
    methods: ['verifySignature', 'computeKeyFingerprint'],
    resolver: (r: Resolvers) => r.resolveConfiguredTrustCrypto,
    installer: (r: Resolvers) => r.installRuntimeHostTrustCryptoResolver,
  },
  {
    port: 'commitMessageCodec', code: 'E_MESSAGE_CODEC_REQUIRED', valid: PORTS.commitMessageCodec,
    methods: ['encodePatch', 'decodePatch', 'encodeCheckpoint', 'decodeCheckpoint', 'encodeAnchor', 'decodeAnchor', 'detectKind'],
    resolver: (r: Resolvers) => r.resolveConfiguredCommitMessageCodec,
    installer: (r: Resolvers) => r.installRuntimeHostCommitMessageCodecResolver,
  },
  {
    port: 'httpClient', code: 'E_SYNC_HTTP_CLIENT_REQUIRED', valid: PORTS.httpClient, methods: ['exchange'],
    resolver: (r: Resolvers) => r.resolveConfiguredSyncHttpClient,
    installer: (r: Resolvers) => r.installRuntimeHostSyncHttpClientResolver,
  },
  {
    port: 'operationPolicy', code: 'E_SYNC_OPERATION_POLICY_REQUIRED', valid: PORTS.operationPolicy,
    methods: ['execute', 'stream'],
    resolver: (r: Resolvers) => r.resolveConfiguredOperationPolicy,
    installer: (r: Resolvers) => r.installRuntimeHostOperationPolicyResolver,
  },
] as const;

/** The ports that a runtime cannot open without; it opens without the two sync ports. */
const REQUIRED_PORT_CASES = PORT_CASES.filter(({ port }) => port !== 'httpClient' && port !== 'operationPolicy');

/** The valid port with one method taken away. */
function without(valid: object, method: string): object {
  return Object.create(valid, { [method]: { value: undefined } });
}

describe('runtime host port validation', () => {
  let resolvers: Resolvers;

  beforeEach(async () => {
    vi.resetModules();
    resolvers = await import('../../../../src/domain/warp/RuntimeHostPortResolvers.ts');
  });

  describe.each(PORT_CASES)('$port', ({ port, code, valid, methods, resolver, installer }) => {
    const resolve = async (supplied: object | string | null | undefined) =>
      await Reflect.apply(resolver(resolvers), null, [supplied, TRUST_ENFORCE]);
    const install = (resolved: object | string | null | undefined): void => {
      Reflect.apply(installer(resolvers), null, [() => Promise.resolve(resolved)]);
    };

    it('returns a supported port, supplied or resolved', async () => {
      await expect(resolve(valid)).resolves.toBe(valid);
      install(valid);
      await expect(resolve(undefined)).resolves.toBe(valid);
    });

    it.each([null, undefined])('refuses an installed resolver that returns %s', async (absent) => {
      install(absent);
      await expect(resolve(undefined)).rejects.toMatchObject({ code, context: { port } });
    });

    it.each([...methods])('refuses a port without %s, supplied or resolved', async (method) => {
      const malformed = without(valid, method);
      const refusal = { code, context: { port, missing: [method] } };

      await expect(resolve(malformed)).rejects.toMatchObject(refusal);
      install(malformed);
      await expect(resolve(undefined)).rejects.toMatchObject(refusal);
    });

    it.each([null, 'x', {}])('refuses a port whose first method is %j and not a function', async (member) => {
      const malformed = Object.create(valid, { [methods[0]]: { value: member } });

      await expect(resolve(malformed)).rejects.toMatchObject({ code, context: { port, missing: [methods[0]] } });
    });

    it('refuses a primitive in place of a port', async () => {
      await expect(resolve('not a port')).rejects.toMatchObject({ code, context: { port, missing: [...methods] } });
    });
  });

  it.each(REQUIRED_PORT_CASES)('refuses a null $port and does not replace it with the default', async ({ code, valid, resolver, installer }) => {
    Reflect.apply(installer(resolvers), null, [() => valid]);

    await expect(Reflect.apply(resolver(resolvers), null, [null, TRUST_ENFORCE]))
      .rejects.toMatchObject({ code });
  });

  it('gives the installed default for a null sync port, as it did before', async () => {
    resolvers.installRuntimeHostSyncHttpClientResolver(() => PORTS.httpClient);
    resolvers.installRuntimeHostOperationPolicyResolver(() => PORTS.operationPolicy);

    await expect(Reflect.apply(resolvers.resolveConfiguredSyncHttpClient, null, [null])).resolves.toBe(PORTS.httpClient);
    await expect(Reflect.apply(resolvers.resolveConfiguredOperationPolicy, null, [null])).resolves.toBe(PORTS.operationPolicy);
  });

  it('does not consult the trust crypto resolver when trust is off', async () => {
    const resolver = vi.fn(() => PORTS.trustCrypto);
    resolvers.installRuntimeHostTrustCryptoResolver(resolver);

    await expect(resolvers.resolveConfiguredTrustCrypto(undefined, TRUST_OFF)).resolves.toBeUndefined();
    expect(resolver).not.toHaveBeenCalled();
    await expect(resolvers.resolveConfiguredTrustCrypto(PORTS.trustCrypto, TRUST_OFF)).resolves.toBe(PORTS.trustCrypto);
  });

  it.each([null, {}])('refuses %j as supplied trust crypto when trust is off', async (trustCrypto) => {
    await expect(Reflect.apply(resolvers.resolveConfiguredTrustCrypto, null, [trustCrypto, TRUST_OFF]))
      .rejects.toMatchObject({ code: 'E_TRUST_CRYPTO_REQUIRED', context: { port: 'trustCrypto' } });
  });

  it('refuses a runtime storage provider that cannot create storage services', async () => {
    await expect(Reflect.apply(resolvers.resolveConfiguredRuntimeStorage, null, [{}])).rejects.toMatchObject({
      code: 'E_RUNTIME_STORAGE_REQUIRED',
      context: { port: 'runtimeStorage', missing: ['createRuntimeStorageServices'] },
    });
  });

  it('refuses a malformed port before the runtime creates its storage services', async () => {
    const history = new InMemoryGraphAdapter();
    const runtimeStorage = new MemoryRuntimeStorageAdapter({ history, clock: new ManualClock() });
    const createServices = vi.spyOn(runtimeStorage, 'createRuntimeStorageServices');

    await expect(Reflect.apply(openRuntimeHostProduct, null, [{
      persistence: history, runtimeStorage, graphName: 'port-validation', writerId: 'alice',
      crypto: without(PORTS.crypto, 'hash'),
    }])).rejects.toMatchObject({ code: 'E_CRYPTO_REQUIRED', context: { port: 'crypto', missing: ['hash'] } });
    expect(createServices).not.toHaveBeenCalled();
  });
});
