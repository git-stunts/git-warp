import type LoggerPort from '../../../ports/LoggerPort.ts';
import type PackMaintenancePort from '../../../ports/PackMaintenancePort.ts';
import type ReplicaIdentityPort from '../../../ports/ReplicaIdentityPort.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import type { WriteAttemptOwnerFilter } from '../../../ports/WriteAttemptJournalPort.ts';
import IntentSequence, { type WriteIntentInput } from '../../api/IntentSequence.ts';
import ReplicaIdentity from '../../api/ReplicaIdentity.ts';
import UnpublishedWriteReceipt from '../../api/UnpublishedWriteReceipt.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import WarpWriteGrant from '../../api/WarpWriteGrant.ts';
import WarpWriteRequest from '../../api/WarpWriteRequest.ts';
import type { WriteReceipt } from '../../api/WriteReceipt.ts';
import { attachReplicaIdentityToReceipt, publishedTipOfReceipt } from '../../api/WriteReceiptIdentity.ts';
import WarpError from '../../errors/WarpError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import { WRITE_PURPOSE } from './ConeWriteLowering.ts';
import type ConeWritePath from './ConeWritePath.ts';
import { ACCESS_DENIED_PREFIX, AUTHORITY_CHANGED } from './UnpublishedWriteCause.ts';

const UNRECOGNIZED_DECISION = 'the access boundary gave no grant';

/**
 * One authored write: authorization before any read, then lowering, then the one publication.
 * The write path and clone-local replica storage open only after a grant, so a denied caller
 * changes nothing in the repository.
 */
export default class ConeWriteExecutor {
  readonly #graph: string;
  readonly #access: WarpAccessPort;
  readonly #path: () => Promise<ConeWritePath>;
  readonly #replicaIdentity: ReplicaIdentityPort | undefined;
  readonly #maintenance: PackMaintenancePort | undefined;
  readonly #logger: LoggerPort;

  constructor(fields: {
    readonly graph: string;
    readonly access: WarpAccessPort;
    readonly path: () => Promise<ConeWritePath>;
    readonly replicaIdentity?: ReplicaIdentityPort;
    /** Told when a granted write ended, whatever its outcome (#1041). */
    readonly maintenance?: PackMaintenancePort;
    readonly logger?: LoggerPort;
  }) {
    this.#graph = fields.graph;
    this.#access = fields.access;
    this.#path = fields.path;
    this.#replicaIdentity = fields.replicaIdentity;
    this.#maintenance = fields.maintenance;
    this.#logger = fields.logger ?? nullLogger;
    Object.freeze(this);
  }

  async execute(actor: string, input: WriteIntentInput): Promise<WriteReceipt> {
    const sequence = IntentSequence.admit(input);
    const request = new WarpWriteRequest({ graph: this.#graph, writer: actor, actor, purpose: WRITE_PURPOSE, intents: sequence.intents });
    const grant = await this.#access.authorizeWrite(request);
    if (!(grant instanceof WarpWriteGrant)) {
      return new UnpublishedWriteReceipt({ graph: this.#graph, writer: actor, actor, cause: accessDeniedCause(grant) });
    }
    try {
      return await this.#executeGranted({ actor, sequence, request, grant });
    } finally {
      this.#maintenance?.afterSave();
    }
  }

  /**
   * Asks again after a writer's indeterminate write. A writer denied now learns nothing of it.
   * Under replica isolation, matches any rotated replica belonging to `actor` without creating
   * `$GIT_DIR/warp/replica-id`, and attaches the receipt's own parsed `ReplicaIdentity`.
   */
  async reconcile(actor: string, attempt: string): Promise<WriteReceipt | null> {
    const grant = await this.#writerGrant(actor);
    if (!(grant instanceof WarpWriteGrant)) {
      return null;
    }
    const receipt = await (await this.#path()).recovery.reconcile(this.#ownerFilter(actor), attempt);
    return receipt === null ? null : this.#attachRecoveredIdentity(receipt);
  }

  /**
   * Lists a writer's attempts that `reconcile` can answer. A writer denied now learns nothing.
   * Under replica isolation, includes attempts across rotated replicas of `actor` without
   * lazily creating `$GIT_DIR/warp/replica-id`.
   */
  async attempts(actor: string): Promise<readonly string[] | WarpAccessDenied> {
    const grant = await this.#writerGrant(actor);
    if (!(grant instanceof WarpWriteGrant)) {
      return grant;
    }
    return await (await this.#path()).recovery.attempts(this.#ownerFilter(actor));
  }

  /** Asks whether a writer may stage content, which writes objects before any intent exists. */
  async authorizeStage(actor: string, size: number): Promise<WarpAccessDenied | null> {
    const grant = await this.#writerGrant(actor);
    if (!(grant instanceof WarpWriteGrant)) {
      return grant;
    }
    return size > grant.budget.bytes ? new WarpAccessDenied('budget-exhausted') : null;
  }

  async #executeGranted(run: {
    readonly actor: string;
    readonly sequence: IntentSequence;
    readonly request: WarpWriteRequest;
    readonly grant: WarpWriteGrant;
  }): Promise<WriteReceipt> {
    if (this.#replicaIdentity === undefined) {
      return await this.#publishForWriter(run, run.actor);
    }
    const identity = await this.#replicaIdentity.resolveForWrite({ graph: this.#graph, actor: run.actor, fenceDivergence: true });
    const receipt = await this.#publishForWriter(run, identity.writer);
    return await this.#finalizeReplicaReceipt(this.#replicaIdentity, receipt, identity);
  }

  async #publishForWriter(run: {
    readonly sequence: IntentSequence;
    readonly request: WarpWriteRequest;
    readonly grant: WarpWriteGrant;
  }, writer: string): Promise<WriteReceipt> {
    const { lowering, publisher } = await this.#path();
    const lowered = await lowering.lower({ writer, sequence: run.sequence, grant: run.grant });
    return lowered instanceof UnpublishedWriteReceipt
      ? lowered
      : await publisher.publish(lowered, async () => await this.#revocation(run.request, run.grant));
  }

  #ownerFilter(actor: string): WriteAttemptOwnerFilter {
    if (this.#replicaIdentity === undefined) {
      return actor;
    }
    return (writerId: string): boolean => writerId === actor || ReplicaIdentity.parseWriterId(writerId)?.actor === actor;
  }

  #attachRecoveredIdentity(receipt: WriteReceipt): WriteReceipt {
    if (this.#replicaIdentity === undefined) {
      return receipt;
    }
    const ownIdentity = ReplicaIdentity.parseWriterId(receipt.writer);
    return ownIdentity === null ? receipt : attachReplicaIdentityToReceipt(receipt, ownIdentity);
  }

  async #finalizeReplicaReceipt(
    replicaPort: ReplicaIdentityPort,
    receipt: WriteReceipt,
    identity: ReplicaIdentity,
  ): Promise<WriteReceipt> {
    const tipSha = publishedTipOfReceipt(receipt);
    if (tipSha !== null) {
      await this.#recordTipBestEffort(replicaPort, identity.writer, tipSha);
    }
    return attachReplicaIdentityToReceipt(receipt, identity);
  }

  /** Post-publication tip recording is best-effort: a failure must never discard a published receipt. */
  async #recordTipBestEffort(replicaPort: ReplicaIdentityPort, writer: string, tipSha: string): Promise<void> {
    try {
      await replicaPort.recordPublishedTip({ graph: this.#graph, writer, tipSha });
    } catch (error) {
      const code = error instanceof WarpError ? error.code : 'E_REPLICA_ID_STORAGE';
      this.#logger.warn('Published write succeeded, but recording clone-local tip fence failed', {
        graph: this.#graph, writer, tipSha, code,
      });
    }
  }

  /** The grant for a call that names no intent. Only a real grant authorizes; anything else a port returns is a denial. */
  async #writerGrant(actor: string): Promise<WarpWriteGrant | WarpAccessDenied> {
    const grant = await this.#access.authorizeWrite(new WarpWriteRequest({ graph: this.#graph, writer: actor, actor, purpose: WRITE_PURPOSE, intents: [] }));
    return grant instanceof WarpWriteGrant || grant instanceof WarpAccessDenied ? grant : new WarpAccessDenied(UNRECOGNIZED_DECISION);
  }

  /**
   * Authority is checked again just before arming, not only at submission. A grant that changed
   * refuses too, since the retained premise binds the one this write was admitted under.
   */
  async #revocation(request: WarpWriteRequest, grant: WarpWriteGrant): Promise<string | null> {
    const current = await this.#access.authorizeWrite(request);
    if (!(current instanceof WarpWriteGrant)) {
      return accessDeniedCause(current);
    }
    return sameGrant(current, grant) ? null : AUTHORITY_CHANGED;
  }
}

function sameGrant(left: WarpWriteGrant, right: WarpWriteGrant): boolean {
  const budgets = left.budget.records === right.budget.records && left.budget.bytes === right.budget.bytes && left.budget.work === right.budget.work;
  return budgets && left.authority === right.authority;
}

/** Only a real grant authorizes. Anything else a port returns is a denial, whatever it claims. */
function accessDeniedCause(decision: WarpAccessDenied | WarpWriteGrant): string {
  return `${ACCESS_DENIED_PREFIX}${decision instanceof WarpAccessDenied ? decision.cause : UNRECOGNIZED_DECISION}`;
}
