/**
 * ReducerSessionFrame — the state a session-backed reducer carries beside
 * its page-backed OR-Set membership: property registers, the observed
 * frontier, lifecycle records, floating tombstones and graph references.
 *
 * @module domain/services/ReducerSessionFrame
 */

import type { LWWRegister } from "../crdt/LWW.ts";
import VersionVector from "../crdt/VersionVector.ts";
import PatchError from "../errors/PatchError.ts";
import ReferenceState from "../graph/reference/ReferenceState.ts";
import FloatingTombstones from "../orset/session/FloatingTombstones.ts";
import StateSession from "../orset/session/StateSession.ts";
import type { EventId } from "../utils/EventId.ts";
import type LegacyEventId from "../utils/LegacyEventId.ts";
import { optionalLifecycleMap } from "./ReducerSessionLifecycle.ts";
import type { StateLifecycleSource } from "./state/StateLifecycle.ts";

/** A property value as the session reducer stores it. */
export type ReducerPropValue =
  | string
  | number
  | boolean
  | null
  | Uint8Array
  | ReducerPropValue[]
  | { [key: string]: ReducerPropValue };

export class ReducerSessionFrame {
  readonly session: StateSession;
  readonly prop: Map<string, LWWRegister<ReducerPropValue>>;
  readonly observedFrontier: VersionVector;
  readonly edgeBirthEvent: Map<string, EventId | LegacyEventId>;
  readonly nodeBirthEvent: Map<string, EventId>;
  readonly nodeClearEvent: Map<string, EventId>;
  readonly nodePendingRemoveEvents: Map<string, readonly EventId[]>;
  readonly edgeRemoveEvent: Map<string, EventId>;
  /** Tombstones of the base state that no entry holds; the trie cannot store them (#1153). */
  readonly floatingTombstones: FloatingTombstones;
  /** Graph references (#819); the trie holds only membership. A frame opened without a base holds none. */
  readonly references: ReferenceState;

  constructor(fields: StateLifecycleSource & {
    readonly session: StateSession;
    readonly prop: Map<string, LWWRegister<ReducerPropValue>>;
    readonly observedFrontier: VersionVector;
    readonly edgeBirthEvent: Map<string, EventId | LegacyEventId>;
    readonly floatingTombstones?: FloatingTombstones;
    readonly references?: ReferenceState;
  }) {
    if (!(fields.session instanceof StateSession)) {
      throw new PatchError("ReducerSessionFrame requires a StateSession");
    }
    const floatingTombstones = fields.floatingTombstones ?? FloatingTombstones.none();
    if (!(floatingTombstones instanceof FloatingTombstones)) {
      throw new PatchError("ReducerSessionFrame requires FloatingTombstones");
    }
    if (!(fields.prop instanceof Map)) {
      throw new PatchError("ReducerSessionFrame requires a prop Map");
    }
    if (!(fields.observedFrontier instanceof VersionVector)) {
      throw new PatchError("ReducerSessionFrame requires a VersionVector");
    }
    if (!(fields.edgeBirthEvent instanceof Map)) {
      throw new PatchError("ReducerSessionFrame requires an edgeBirthEvent Map");
    }
    const references = fields.references ?? ReferenceState.empty();
    if (!(references instanceof ReferenceState)) {
      throw new PatchError("ReducerSessionFrame requires a ReferenceState");
    }
    this.session = fields.session;
    this.prop = fields.prop;
    this.observedFrontier = fields.observedFrontier;
    this.edgeBirthEvent = fields.edgeBirthEvent;
    this.nodeBirthEvent = optionalLifecycleMap(fields.nodeBirthEvent, "nodeBirthEvent");
    this.nodeClearEvent = optionalLifecycleMap(fields.nodeClearEvent, "nodeClearEvent");
    this.nodePendingRemoveEvents = optionalLifecycleMap(fields.nodePendingRemoveEvents, "nodePendingRemoveEvents");
    this.edgeRemoveEvent = optionalLifecycleMap(fields.edgeRemoveEvent, "edgeRemoveEvent");
    this.floatingTombstones = floatingTombstones;
    this.references = references;
    Object.freeze(this);
  }

  propSize(): number {
    return this.prop.size;
  }

  hasProp(encodedKey: string): boolean {
    return this.prop.has(encodedKey);
  }

  getEncodedProp(encodedKey: string): LWWRegister<ReducerPropValue> | undefined {
    return this.prop.get(encodedKey);
  }
}
