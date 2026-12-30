import { Dot } from "../../crdt/Dot.ts";
import { decodeObservedDot } from "../../crdt/decodeObservedDot.ts";
import type VersionVector from "../../crdt/VersionVector.ts";
import ShadowTrieORSetError from "../../errors/ShadowTrieORSetError.ts";
import ORSetElementState from "../ORSetElementState.ts";
import TrieCursor from "../trie/TrieCursor.ts";
import TrieFlusher from "../trie/TrieFlusher.ts";
import type FlushResult from "../trie/FlushResult.ts";
import type ArtifactStagingPort from "../../../ports/ArtifactStagingPort.ts";

export interface ShadowTrieORSetInit {
  readonly cursor: TrieCursor;
  readonly flusher: TrieFlusher;
}

/**
 * Async storage-backed ORSet engine built on the trie substrate.
 *
 * This is an internal engine, not the domain-facing session seam.
 * `StateSession` will own lifetime and compose one or more of these
 * engines later.
 *
 * A remove is by dot (#1120): it tombstones each observed dot whichever
 * element holds it, as the in-memory `ORSet` and the `full-v7` state do.
 * The trie is routed by element and has no index by dot, so the engine
 * keeps two sets of encoded dots in memory:
 *
 * - The tombstones that an add can still meet under an element whose entry
 *   does not hold them: the tombstones of the base state that the engine
 *   was given (or of the retained trie, read by one leaf scan), and the
 *   dots of its own removes that the named element did not hold. An add of
 *   such a dot arrives tombstoned.
 * - The unsettled dots: the dots of its own removes that the named element
 *   did not hold, and whose add it has not seen since. Another element can
 *   hold such a dot live in the trie. Reads count it as tombstoned at once,
 *   without a scan. `settle` stores the tombstone under each element that
 *   holds the dot, with one leaf scan, before the final flush.
 *
 * A dot is expected to belong to one add. The engine therefore takes the
 * add of an unsettled dot as the only holder of that dot.
 */
export default class ShadowTrieORSet {
  readonly #cursor: TrieCursor;
  readonly #flusher: TrieFlusher;
  readonly #tombstones = new Set<string>();
  readonly #unsettled = new Set<string>();
  #tombstonesKnown: boolean;
  #leafScans = 0;

  constructor(init: ShadowTrieORSetInit) {
    if (!(init.cursor instanceof TrieCursor)) {
      throw new ShadowTrieORSetError(
        "ShadowTrieORSet requires a TrieCursor",
        { context: { field: "cursor" } },
      );
    }
    if (!(init.flusher instanceof TrieFlusher)) {
      throw new ShadowTrieORSetError(
        "ShadowTrieORSet requires a TrieFlusher",
        { context: { field: "flusher" } },
      );
    }
    this.#cursor = init.cursor;
    this.#flusher = init.flusher;
    // An empty trie holds no tombstone, so there is nothing to learn.
    this.#tombstonesKnown = !init.cursor.hasPersistedRoot();
    Object.freeze(this);
  }

  async contains(element: string): Promise<boolean> {
    if (this.#unsettled.size === 0) {
      return await this.#cursor.contains(element);
    }
    const state = await this.getElementState(element);
    return state !== null && state.hasLiveDots();
  }

  async getDots(element: string): Promise<ReadonlySet<string>> {
    if (this.#unsettled.size === 0) {
      return await this.#cursor.getDots(element);
    }
    const state = await this.getElementState(element);
    return state === null ? new Set<string>() : state.dots;
  }

  async getElementState(element: string): Promise<ORSetElementState | null> {
    const state = await this.#cursor.getElementState(element);
    return state === null ? null : this.#withUnsettledTombstones(state);
  }

  /**
   * Adds the dot under the element. A dot that is already tombstoned
   * arrives tombstoned, whichever element the remove named (#1120).
   */
  async add(element: string, dot: Dot): Promise<void> {
    await this.#cursor.add(element, dot);
    await this.#learnTombstones();
    const encodedDot = Dot.encode(dot);
    if (this.#tombstones.has(encodedDot)) {
      await this.#cursor.removeElement(element, new Set([encodedDot]));
      this.#unsettled.delete(encodedDot);
    }
  }

  async remove(observedDots: ReadonlySet<string>): Promise<void> {
    await this.#cursor.remove(observedDots);
  }

  /**
   * Tombstones the observed dots of a remove that names one element. A
   * remove can arrive before the add it observed (#1119), so each observed
   * dot that the element's entry does not hold yet is first reserved under
   * that entry. The tombstone then survives until the add arrives, as in
   * the in-memory ORSet, and the result does not depend on replay order.
   *
   * Another element can hold a reserved dot (#1120), so the engine also
   * remembers each reserved dot as an unsettled tombstone.
   */
  async removeElement(element: string, observedDots: ReadonlySet<string>): Promise<void> {
    const reserved = await this.#reserveObservedDots(element, observedDots);
    await this.#cursor.removeElement(element, observedDots);
    for (const encodedDot of reserved) {
      this.#tombstones.add(encodedDot);
      this.#unsettled.add(encodedDot);
    }
  }

  /** Reserves each observed dot that the element's entry does not hold, and returns those dots. */
  async #reserveObservedDots(
    element: string,
    observedDots: ReadonlySet<string>,
  ): Promise<readonly string[]> {
    const reserved: string[] = [];
    if (observedDots.size === 0) {
      return reserved;
    }
    const held = heldDots(await this.#cursor.getElementState(element));
    for (const encodedDot of observedDots) {
      const dot = held.has(encodedDot) ? null : decodeObservedDot(encodedDot);
      if (dot !== null) {
        await this.#cursor.add(element, dot);
        reserved.push(encodedDot);
      }
    }
    return reserved;
  }

  /**
   * Gives the engine every tombstoned dot of the state that its trie holds,
   * so that it does not scan the trie for them (#1120).
   */
  adoptTombstones(encodedDots: Iterable<string>): void {
    for (const encodedDot of encodedDots) {
      this.#tombstones.add(encodedDot);
    }
    this.#tombstonesKnown = true;
  }

  /**
   * Stores each unsettled tombstone under every element that holds the dot.
   * It scans the leaves once, and only when a dot is unsettled. It can
   * dirty pages, so the caller settles before it counts the dirty pages of
   * a final flush.
   */
  async settle(): Promise<void> {
    if (this.#unsettled.size === 0) {
      return;
    }
    await this.#cursor.remove(this.#unsettled);
    this.#unsettled.clear();
    this.#leafScans += 1;
  }

  /**
   * Leaf scans that this engine paid for tombstones (#1120): one to learn
   * the tombstones of a retained trie that it opened without them, and one
   * for each `settle` that had an unsettled dot.
   */
  leafScanCount(): number {
    return this.#leafScans;
  }

  async compact(includedVV: VersionVector): Promise<void> {
    await this.#cursor.compact(includedVV);
  }

  async *scan(): AsyncIterable<string> {
    if (this.#unsettled.size === 0) {
      yield* this.#cursor.scan();
      return;
    }
    for await (const state of this.scanElementStates()) {
      if (state.hasLiveDots()) {
        yield state.element;
      }
    }
  }

  async *scanElementStates(): AsyncIterable<ORSetElementState> {
    for await (const state of this.#cursor.scanElementStates()) {
      yield this.#withUnsettledTombstones(state);
    }
  }

  dirtyPageCount(): number {
    return this.#cursor.dirtyPageCount();
  }

  /** Flushes the pages as they are. It does not settle: see `settle`. */
  async prepareFlush(staging?: ArtifactStagingPort): Promise<FlushResult> {
    return await this.#flusher.flush(this.#cursor.snapshot(), staging);
  }

  acceptFlush(result: FlushResult): void {
    this.#cursor.rebase(result.rootOid);
  }

  async flush(): Promise<FlushResult> {
    await this.settle();
    const result = await this.prepareFlush();
    this.acceptFlush(result);
    return result;
  }

  /** Reads the tombstones of a retained trie, once, when the engine was not given them. */
  async #learnTombstones(): Promise<void> {
    if (this.#tombstonesKnown) {
      return;
    }
    for await (const state of this.#cursor.scanElementStates()) {
      for (const encodedDot of state.tombstonedDots) {
        this.#tombstones.add(encodedDot);
      }
    }
    this.#tombstonesKnown = true;
    this.#leafScans += 1;
  }

  /** The entry as a read sees it: an unsettled dot that it holds live counts as tombstoned. */
  #withUnsettledTombstones(state: ORSetElementState): ORSetElementState {
    if (this.#unsettled.size === 0) {
      return state;
    }
    const live = state.dots;
    const unsettled = [...live].filter((encodedDot) => this.#unsettled.has(encodedDot));
    if (unsettled.length === 0) {
      return state;
    }
    return new ORSetElementState({
      element: state.element,
      dots: new Set([...live].filter((encodedDot) => !this.#unsettled.has(encodedDot))),
      tombstonedDots: new Set([...state.tombstonedDots, ...unsettled]),
    });
  }
}

/** The live and tombstoned dots of an entry, read once: each getter copies its set. */
function heldDots(state: ORSetElementState | null): ReadonlySet<string> {
  return state === null ? new Set<string>() : new Set([...state.dots, ...state.tombstonedDots]);
}
