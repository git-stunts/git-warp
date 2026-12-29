import GraphReferenceError from '../errors/GraphReferenceError.ts';
import type ReferenceState from '../graph/reference/ReferenceState.ts';
import type { EventId } from '../utils/EventId.ts';
import type OwnedReferenceMarkObstruction from './OwnedReferenceMarkObstruction.ts';
import type OwnedReferencePatchObstruction from './OwnedReferencePatchObstruction.ts';
import type OwnedReferenceStateObstruction from './OwnedReferenceStateObstruction.ts';
import ReferenceAdmissionPolicy, { type AdmissionPatch } from './ReferenceAdmissionPolicy.ts';

/**
 * The one step where a patch or a saved state passes owned-reference
 * admission before it becomes reducer input (#1313, ruling RQ-3 of #819).
 *
 * `ReferenceAdmissionPolicy` is the decision rule. This step is the only
 * caller of that rule: every reduction entry, every saved-state source
 * (checkpoint, retained replay basis, state-cache snapshot, boundary record,
 * cone records) and every saved-basis mark goes through it. The op semantics
 * of the reducer never read the gate.
 *
 * The step runs under the policy that a runtime injects. An entry that
 * received no policy passes `undefined`, and the step then runs under the
 * production policy. This is the only place that resolves an absent policy,
 * so no entry holds a policy default of its own.
 */
export default class ReferenceAdmissionStep {
  static readonly #steps = new WeakMap<ReferenceAdmissionPolicy, ReferenceAdmissionStep>();

  readonly #policy: ReferenceAdmissionPolicy;

  private constructor(policy: ReferenceAdmissionPolicy) {
    this.#policy = policy;
    Object.freeze(this);
  }

  /**
   * The step under `injected`, or under the production policy when the entry
   * injected none. A look-alike policy is refused, so it cannot open the gate.
   * One policy has one step.
   */
  static under(injected: ReferenceAdmissionPolicy | undefined): ReferenceAdmissionStep {
    const policy = injected === undefined ? ReferenceAdmissionPolicy.CURRENT : injected;
    if (!(policy instanceof ReferenceAdmissionPolicy)) {
      throw new GraphReferenceError('An owned-reference admission step runs under a ReferenceAdmissionPolicy', 'E_GRAPH_REFERENCE_INVALID');
    }
    const known = ReferenceAdmissionStep.#steps.get(policy);
    if (known !== undefined) {
      return known;
    }
    const step = new ReferenceAdmissionStep(policy);
    ReferenceAdmissionStep.#steps.set(policy, step);
    return step;
  }

  /** The policy this step runs under; an owner passes it on to the entries it calls. */
  get policy(): ReferenceAdmissionPolicy {
    return this.#policy;
  }

  /** Admits `patch` as a whole before any of its ops is applied; throws the typed admission error when it is refused. */
  admitPatch(patch: AdmissionPatch, patchSha: string): void {
    this.#policy.requirePatch(patch, patchSha);
  }

  /** Admits the single op at `event`; throws the typed admission error when it is refused. */
  admitOp(op: object | undefined, event: EventId): void {
    this.#policy.requireOp(op, event);
  }

  /** Admits the references of a saved state before it is a starting state; throws the typed admission error when they are refused. */
  admitState(references: ReferenceState): void {
    this.#policy.requireState(references);
  }

  /** The obstruction that refuses `patch`, as a value; null when the patch is admitted. */
  refusedPatch(patch: AdmissionPatch, patchSha: string): OwnedReferencePatchObstruction | null {
    return this.#policy.patchObstruction(patch, patchSha);
  }

  /** The obstruction that refuses the references of a saved state, as a value; null when they are admitted. */
  refusedState(references: ReferenceState): OwnedReferenceStateObstruction | null {
    return this.#policy.stateObstruction(references);
  }

  /** The obstruction that refuses a saved basis that carries the owned-fact mark (#1310), as a value; null when it is admitted. */
  refusedMark(basis: string): OwnedReferenceMarkObstruction | null {
    return this.#policy.markObstruction(basis);
  }
}
