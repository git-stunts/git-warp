import { describe, expect, it } from 'vitest';
import {
  getDefaultRuntimeHostNodePorts,
  type RuntimeHostNodePorts,
} from '../../../src/application/RuntimeHostNodeDefaults.ts';
import {
  resolveConfiguredClock,
  resolveConfiguredCodec,
  resolveConfiguredCommitMessageCodec,
  resolveConfiguredCrypto,
  resolveConfiguredOperationPolicy,
  resolveConfiguredRandom,
  resolveConfiguredSyncHttpClient,
  resolveConfiguredTrustCrypto,
} from '../../../src/domain/warp/RuntimeHostPortResolvers.ts';

/*
 * The unit setup file (vitest.config.ts setupFiles) installs the default Node
 * runtime ports lazily. Oracle: with no explicit port, each resolver returns
 * the default singleton of `getDefaultRuntimeHostNodePorts()` itself. The map
 * is typed by the port names, so a new default port fails to compile here
 * until the setup and this test resolve it.
 */
const RESOLVED: { readonly [Name in keyof RuntimeHostNodePorts]: () => Promise<RuntimeHostNodePorts[Name] | undefined> } = {
  codec: async () => await resolveConfiguredCodec(undefined),
  crypto: async () => await resolveConfiguredCrypto(undefined),
  random: async () => await resolveConfiguredRandom(undefined),
  clock: async () => await resolveConfiguredClock(undefined),
  trustCrypto: async () => await resolveConfiguredTrustCrypto(undefined, { mode: 'enforce', pin: null }),
  commitMessageCodec: async () => await resolveConfiguredCommitMessageCodec(undefined),
  httpClient: async () => await resolveConfiguredSyncHttpClient(undefined),
  operationPolicy: async () => await resolveConfiguredOperationPolicy(undefined),
};

describe('unit setup: lazy default runtime ports', () => {
  it.each(Object.keys(RESOLVED))('resolves the default %s singleton', async (name) => {
    const defaults: Readonly<Record<string, object>> = getDefaultRuntimeHostNodePorts();
    const resolvers: Readonly<Record<string, () => Promise<object | undefined>>> = RESOLVED;
    expect(await resolvers[name]?.()).toBe(defaults[name]);
  });

  it('covers every default port', () => {
    expect(Object.keys(RESOLVED).sort()).toEqual(Object.keys(getDefaultRuntimeHostNodePorts()).sort());
  });
});
