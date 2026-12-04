import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import type { WriteReceipt } from '../../api/WriteReceipt.ts';
import IntentSequence, { type WriteIntentInput } from '../../api/IntentSequence.ts';
import UnpublishedWriteReceipt from '../../api/UnpublishedWriteReceipt.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import WarpWriteGrant from '../../api/WarpWriteGrant.ts';
import WarpWriteRequest from '../../api/WarpWriteRequest.ts';
import { WRITE_PURPOSE } from './ConeWriteLowering.ts';
import type ConeWritePath from './ConeWritePath.ts';
import { ACCESS_DENIED_PREFIX, AUTHORITY_CHANGED } from './UnpublishedWriteCause.ts';

const UNRECOGNIZED_DECISION = 'the access boundary gave no grant';

/**
 * One authored write: authorization before any read, then lowering, then the one publication.
 * The write path opens only after a grant, so a denied caller changes nothing in the repository.
 */
export default class ConeWriteExecutor {
  readonly #graph: string;
  readonly #access: WarpAccessPort;
  readonly #path: () => Promise<ConeWritePath>;

  constructor(fields: {
    readonly graph: string;
    readonly access: WarpAccessPort;
    readonly path: () => Promise<ConeWritePath>;
  }) {
    this.#graph = fields.graph;
    this.#access = fields.access;
    this.#path = fields.path;
    Object.freeze(this);
  }

  async execute(writer: string, input: WriteIntentInput): Promise<WriteReceipt> {
    const sequence = IntentSequence.from(input);
    const request = new WarpWriteRequest({ graph: this.#graph, writer, purpose: WRITE_PURPOSE, intents: sequence.intents });
    const grant = await this.#access.authorizeWrite(request);
    if (!(grant instanceof WarpWriteGrant)) {
      return new UnpublishedWriteReceipt({ graph: this.#graph, writer, cause: accessDeniedCause(grant) });
    }
    const { lowering, publisher } = await this.#path();
    const lowered = await lowering.lower({ writer, sequence, grant });
    return lowered instanceof UnpublishedWriteReceipt ? lowered : await publisher.publish(lowered, async () => await this.#revocation(request, grant));
  }

  /** Asks again after a writer's indeterminate write. A writer denied now learns nothing of it, as if no record remained. */
  async reconcile(writer: string, attempt: string): Promise<WriteReceipt | null> {
    const grant = await this.#writerGrant(writer);
    return grant instanceof WarpWriteGrant ? await (await this.#path()).recovery.reconcile(writer, attempt) : null;
  }

  /** Lists a writer's attempts that `reconcile` can answer. A writer denied now learns nothing of them. */
  async attempts(writer: string): Promise<readonly string[] | WarpAccessDenied> {
    const grant = await this.#writerGrant(writer);
    return grant instanceof WarpWriteGrant ? await (await this.#path()).recovery.attempts(writer) : grant;
  }

  /** Asks whether a writer may stage content, which writes objects before any intent exists. */
  async authorizeStage(writer: string, size: number): Promise<WarpAccessDenied | null> {
    const grant = await this.#writerGrant(writer);
    if (!(grant instanceof WarpWriteGrant)) {
      return grant;
    }
    return size > grant.budget.bytes ? new WarpAccessDenied('budget-exhausted') : null;
  }

  /** The grant for a call that names no intent. Only a real grant authorizes; anything else a port returns is a denial. */
  async #writerGrant(writer: string): Promise<WarpWriteGrant | WarpAccessDenied> {
    const grant = await this.#access.authorizeWrite(new WarpWriteRequest({ graph: this.#graph, writer, purpose: WRITE_PURPOSE, intents: [] }));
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
