import PersistenceError from '../../src/domain/errors/PersistenceError.ts';
import ObservationAttemptId from '../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../src/domain/services/custody/ObservationBudget.ts';
import ObservationDependencyClaim from '../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../src/domain/services/custody/ObservationWritePremise.ts';
import WriteAttemptRecord from '../../src/domain/services/write/WriteAttemptRecord.ts';
import type { WritePublicationHistory } from '../../src/domain/services/write/WritePublicationProbe.ts';
import AssetHandle from '../../src/domain/storage/AssetHandle.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { createGitCasPatchStorage } from '../../src/ports/CommitMessageCodecPort.ts';
import type { NodeInfo } from '../../src/ports/CommitPort.ts';

/**
 * Alice's writer chain for checks of finalized write outcomes (#1074 review F-11): the attempt's
 * predecessor, then at most one commit after it, which is either the attempt's own or another's.
 */
export const PREDECESSOR = 'd'.repeat(40);
export const OWN_COMMIT = 'c'.repeat(40);
export const OTHER_COMMIT = 'e'.repeat(40);
export const ATTEMPT = '1'.padStart(32, '0');
export const OTHER_ATTEMPT = 'f'.repeat(32);

/** Alice's attempt after `predecessor`. */
export function chainedAttemptRecord(predecessor: string = PREDECESSOR): WriteAttemptRecord {
  const writePremise = new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: 'alice', predecessor });
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(ATTEMPT), new ObservationBindings({
      basis: predecessor, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
      budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [],
      dependencies: ObservationDependencyClaim.NONE, writePremise,
    })),
    admission: 'derived', races: [], occurrences: [], savedAt: 1,
  });
}

/** Alice's chain, ending at `tip`. Each known commit follows the predecessor and names its attempt; any other commit cannot be read. */
export default class ScriptedWriterChain implements WritePublicationHistory {
  readonly #tip: string;
  readonly #attempts: ReadonlyMap<string, string> = new Map([[OWN_COMMIT, ATTEMPT], [OTHER_COMMIT, OTHER_ATTEMPT]]);

  constructor(tip: string) {
    this.#tip = tip;
  }

  readRef(): Promise<string | null> {
    return Promise.resolve(this.#tip);
  }

  getNodeInfo(sha: string): Promise<NodeInfo> {
    const attempt = this.#attempts.get(sha);
    if (attempt === undefined) {
      return Promise.reject(new PersistenceError(`Missing Git object: ${sha}`, PersistenceError.E_MISSING_OBJECT));
    }
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
      kind: 'patch', graph: 'g', writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle(`asset:${attempt}`),
      storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: attempt,
    });
    return Promise.resolve({ sha, message, author: 'a', date: 'd', parents: [PREDECESSOR] });
  }

  firstParentsSince(range: { readonly tip: string; readonly stopAt: string | null }): Promise<readonly string[]> {
    return Promise.resolve(range.tip === range.stopAt ? [] : [range.tip]);
  }

  isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return Promise.resolve(descendant === this.#tip && (ancestor === this.#tip || ancestor === PREDECESSOR));
  }
}

/** A chain whose reads fail for a while, as a held lock or a failed git process leaves it. */
export class UnreadableWriterChain extends ScriptedWriterChain {
  override readRef(): Promise<string | null> {
    return Promise.reject(new PersistenceError('the writer ref could not be read', PersistenceError.E_REF_IO));
  }
}
