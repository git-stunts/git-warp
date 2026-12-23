import {
  installRuntimeHostClockResolver,
  installRuntimeHostCodecResolver,
  installRuntimeHostCommitMessageCodecResolver,
  installRuntimeHostCryptoResolver,
  installRuntimeHostOperationPolicyResolver,
  installRuntimeHostRandomResolver,
  installRuntimeHostSyncHttpClientResolver,
  installRuntimeHostTrustCryptoResolver,
} from '../../src/domain/warp/RuntimeHostPortResolvers.ts';
import type { RuntimeHostNodePorts } from '../../src/application/RuntimeHostNodeDefaults.ts';

/*
 * Installs the default Node runtime ports for every test file, as
 * `installDefaultRuntimeHostNodePorts()` does, but loads the adapters only
 * when a test first resolves a port. Most test files never do, so they do not
 * pay for the codec, crypto, and trailer modules. The resolver contract
 * accepts a promise, and the dynamic import returns the module instance that
 * the test file imports, so a resolved port is the same default singleton.
 * Because the adapters load late, a test file that mocks an adapter module
 * (`vi.mock`) gets that mock as the resolved default port.
 */
async function defaults(): Promise<RuntimeHostNodePorts> {
  const { getDefaultRuntimeHostNodePorts } = await import('../../src/application/RuntimeHostNodeDefaults.ts');
  return getDefaultRuntimeHostNodePorts();
}

installRuntimeHostCodecResolver(async () => (await defaults()).codec);
installRuntimeHostCryptoResolver(async () => (await defaults()).crypto);
installRuntimeHostRandomResolver(async () => (await defaults()).random);
installRuntimeHostClockResolver(async () => (await defaults()).clock);
installRuntimeHostTrustCryptoResolver(async () => (await defaults()).trustCrypto);
installRuntimeHostCommitMessageCodecResolver(async () => (await defaults()).commitMessageCodec);
installRuntimeHostSyncHttpClientResolver(async () => (await defaults()).httpClient);
installRuntimeHostOperationPolicyResolver(async () => (await defaults()).operationPolicy);
