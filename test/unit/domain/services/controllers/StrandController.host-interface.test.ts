import GitAllocationFloorStoreAdapter from '../../../../../src/infrastructure/adapters/GitAllocationFloorStoreAdapter.ts';
import { describe, expect, it, vi } from 'vitest';

import StrandController, {
  type StrandHost,
} from '../../../../../src/domain/services/controllers/StrandController.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import InMemoryGraphAdapter from '../../../../../test/helpers/InMemoryGraphAdapter.ts';
import CryptoPort from '../../../../../src/ports/CryptoPort.ts';

import type Patch from '../../../../../src/domain/types/Patch.ts';
import type { HashablePayload } from '../../../../../src/domain/types/conflict/HashablePayload.ts';
import SequenceRandomPort from '../../../../helpers/SequenceRandomPort.ts';

class StrandControllerCrypto extends CryptoPort {
  async hash(_algorithm: string, _data: string | Uint8Array): Promise<string> {
    return 'digest';
  }

  async hmac(_algorithm: string, _key: string | Uint8Array, _data: string | Uint8Array): Promise<Uint8Array> {
    return new Uint8Array();
  }

  timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
    return a.byteLength === b.byteLength;
  }
}

function createStrandHost(): StrandHost {
  const persistence = new InMemoryGraphAdapter();
  return {
    _graphName: 'strand-host-interface',
    _writerId: 'writer1',
    _persistence: persistence,
    _allocationFloors: new GitAllocationFloorStoreAdapter({ history: persistence, graphName: 'strand-host-interface' }),
    _dotRepairs: null,
    _crypto: new StrandControllerCrypto(),
    _random: new SequenceRandomPort(),
    _loadPatchChainFromSha: async (_sha: string): Promise<Array<{ patch: Patch; sha: string }>> => [],
    _loadWriterPatches: async (_writerId: string): Promise<Array<{ patch: Patch; sha: string }>> => [],
    _maxObservedLamport: 0,
    _provenanceIndex: null,
    _provenanceDegraded: false,
    _cachedCeiling: null,
    _cachedFrontier: null,
    _lastFrontier: null,
    _setMaterializedState: async () => undefined,
    getFrontier: async () => new Map<string, string>(),
    _patchInProgress: false,
    _stateDirty: false,
    _cachedViewHash: null,
    _cachedState: null,
    _patchJournal: null,
    _strandStore: {
      readDescriptor: async () => null,
      readDescriptorRevision: vi.fn().mockRejectedValue(new Error('unexpected descriptor revision read')),
      publishDescriptor: async () => {
        throw new Error('unused descriptor publication');
      },
      listStrandIds: async () => [],
      hasDescriptor: async () => false,
      deleteDescriptor: async () => false,
    },
    _assetStorage: null,
    _commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    _logger: null,
    _codec: {
      encode(_value: HashablePayload): Uint8Array {
        return new Uint8Array();
      },
    },
    _onDeleteWithData: 'warn',
    _referenceAdmission: ReferenceAdmissionPolicy.CURRENT,
  };
}

describe('StrandController host interface', () => {
  it('constructs from the named controller capability interface', () => {
    const host = createStrandHost();
    const controller = new StrandController(host);

    expect(controller._host).toBe(host);
    expect(host._strandStore.readDescriptorRevision).not.toHaveBeenCalled();
  });
});
