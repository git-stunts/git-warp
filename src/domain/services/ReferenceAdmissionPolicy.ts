import GraphReferenceError from '../errors/GraphReferenceError.ts';
import OwnedGraphReference from '../graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../graph/reference/OwnedReferenceActivation.ts';
import OwnedReferenceAdmissionClosed from '../graph/reference/OwnedReferenceAdmissionClosed.ts';
import ReferenceState from '../graph/reference/ReferenceState.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import type { EventId } from '../utils/EventId.ts';
import OwnedReferenceMarkObstruction from './OwnedReferenceMarkObstruction.ts';
import OwnedReferencePatchObstruction from './OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from './OwnedReferenceStateObstruction.ts';

/** The parts of a patch that admission reads. */
export type AdmissionPatch = {
  readonly writer: string;
  readonly lamport: number;
  readonly ops: ReadonlyArray<object | undefined>;
};

/** The mark of a stored basis: whether the history behind it holds an owned fact. */
export type StoredOwnedMark = { readonly holdsOwnedFacts: boolean };

/** Where one op sits in its patch. */
type OpPosition = { readonly patchSha: string; readonly writer: string; readonly lamport: number; readonly opIndex: number };

/**
 * Owned-reference admission for every way a fact enters state (#1200 ruling
 * M6, #819 F-8): local execution, sync ingress, imported history, session
 * replay, checkpoint reconstruction and the cone fold.
 *
 * The codec recognises an owned `ReferenceAttach`; this policy decides
 * whether its obligations can be honoured; the reducer interprets only
 * admitted history and never reads the gate. Each reduction entry runs the
 * check on a whole patch before it applies any op, so a refused patch is
 * never partly applied. Refusals are values; a throwing API reports
 * `toError()`, a `GraphReferenceError` with code
 * `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, the same code the patch builder uses.
 */
export default class ReferenceAdmissionPolicy {
  readonly #activation: OwnedReferenceActivation;

  /** The production policy: the activation gate of `OWNED_REFERENCE_ADMISSION_OPEN`. */
  static readonly CURRENT: ReferenceAdmissionPolicy = new ReferenceAdmissionPolicy(OwnedReferenceActivation.CURRENT);

  /** The policy that refuses every owned reference, whatever the production gate says, because its caller gave none. */
  static readonly #CLOSED: ReferenceAdmissionPolicy = new ReferenceAdmissionPolicy(OwnedReferenceActivation.orClosed(undefined));

  private constructor(activation: OwnedReferenceActivation) {
    this.#activation = activation;
    Object.freeze(this);
  }

  /** A policy over `activation`; #821 and its tests inject an open gate. */
  static of(activation: OwnedReferenceActivation): ReferenceAdmissionPolicy {
    if (!(activation instanceof OwnedReferenceActivation)) {
      throw new GraphReferenceError('A reference admission policy needs an owned-reference activation gate', 'E_GRAPH_REFERENCE_INVALID');
    }
    return new ReferenceAdmissionPolicy(activation);
  }

  /**
   * The policy that a reduction entry runs under: `injected`, or the closed
   * policy when its caller passed none (#1313). This is the only place that
   * resolves an absent policy. It never answers the production policy, so a
   * caller that forgets its host policy is refused after #821 opens the
   * production gate; it does not admit by accident.
   */
  static orClosed(injected: ReferenceAdmissionPolicy | undefined): ReferenceAdmissionPolicy {
    return injected ?? ReferenceAdmissionPolicy.#CLOSED;
  }

  /** The gate that a patch builder of the same host writes under, so a write and its replay decide alike (#1643). */
  get activation(): OwnedReferenceActivation {
    return this.#activation;
  }

  get isOpen(): boolean {
    return this.#activation.isOpen;
  }

  /** The obstruction for the first owned attach of `patch` while the gate is closed; null when the patch is admitted. */
  patchObstruction(patch: AdmissionPatch, patchSha: string): OwnedReferencePatchObstruction | null {
    for (const [opIndex, op] of patch.ops.entries()) {
      const obstruction = this.#opObstruction(op, { patchSha, writer: patch.writer, lamport: patch.lamport, opIndex });
      if (obstruction !== null) {
        return obstruction;
      }
    }
    return null;
  }

  #opObstruction(op: object | undefined, at: OpPosition): OwnedReferencePatchObstruction | null {
    if (!(op instanceof ReferenceAttach)) {
      return null;
    }
    const admitted = this.#activation.admit(op.parts.reference);
    return admitted instanceof OwnedReferenceAdmissionClosed
      ? new OwnedReferencePatchObstruction({ ...at, reference: admitted.reference, closure: admitted.closure })
      : null;
  }

  /** The obstruction for stored references that hold an owned fact while the gate is closed; null when admitted. */
  stateObstruction(references: ReferenceState): OwnedReferenceStateObstruction | null {
    if (!(references instanceof ReferenceState)) {
      throw new GraphReferenceError('Reference admission reads a ReferenceState', 'E_GRAPH_REFERENCE_INVALID');
    }
    const facts = references.facts().facts();
    const [first] = facts;
    if (first === undefined || !(this.#activation.admit(first.reference) instanceof OwnedReferenceAdmissionClosed)) {
      return null;
    }
    return new OwnedReferenceStateObstruction({ fact: first, factCount: facts.length, closure: this.#activation.closure });
  }

  /**
   * The obstruction for a saved basis that carries the owned-fact mark while
   * the gate is closed; null when admitted (#1310). The mark says only that
   * the basis holds an owned fact, so this reads no fact.
   */
  markObstruction(basis: string): OwnedReferenceMarkObstruction | null {
    return this.#activation.isOpen ? null : new OwnedReferenceMarkObstruction({ basis, closure: this.#activation.closure });
  }

  /**
   * The whole mark check of a stored cone basis (#1352) or a retained
   * materialization (#1657): the obstruction when `mark` says that the basis
   * holds owned facts and the gate is closed; null when the basis holds none
   * or is admitted. `basis` names it in a refusal.
   */
  storedBasisObstruction(mark: StoredOwnedMark, basis: string): OwnedReferenceMarkObstruction | null {
    return mark.holdsOwnedFacts ? this.markObstruction(basis) : null;
  }

  /** Throws the typed admission error when the stored basis named `basis` is marked and refused (#1657). */
  requireStoredBasis(mark: StoredOwnedMark, basis: string): void {
    const obstruction = this.storedBasisObstruction(mark, basis);
    if (obstruction !== null) {
      throw obstruction.toError();
    }
  }

  /** Whether `patch` attaches an owned reference, whatever the gate; a fold that admits it holds an owned fact (#1310). */
  attachesOwnedReference(patch: AdmissionPatch): boolean {
    return patch.ops.some((op) => op instanceof ReferenceAttach && op.parts.reference instanceof OwnedGraphReference);
  }

  /** Throws the typed admission error when `patch` is refused; reducer entries call this before any op. */
  requirePatch(patch: AdmissionPatch, patchSha: string): void {
    const obstruction = this.patchObstruction(patch, patchSha);
    if (obstruction !== null) {
      throw obstruction.toError();
    }
  }

  /** Throws the typed admission error when the single op at `event` is refused. */
  requireOp(op: object | undefined, event: EventId): void {
    const obstruction = this.#opObstruction(op, { patchSha: event.patchSha, writer: event.writerId, lamport: event.lamport, opIndex: event.opIndex });
    if (obstruction !== null) {
      throw obstruction.toError();
    }
  }

  /** Throws the typed admission error when stored `references` are refused. */
  requireState(references: ReferenceState): void {
    const obstruction = this.stateObstruction(references);
    if (obstruction !== null) {
      throw obstruction.toError();
    }
  }
}
