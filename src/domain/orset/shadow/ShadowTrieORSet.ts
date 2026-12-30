import { Dot } from "../../crdt/Dot.ts";
import { decodeObservedDot } from "../../crdt/decodeObservedDot.ts";
import type VersionVector from "../../crdt/VersionVector.ts";
import ShadowTrieORSetError from "../../errors/ShadowTrieORSetError.ts";
import ORSetElementState from "../ORSetElementState.ts";
import TrieCursor from "../trie/TrieCursor.ts";
import { validateDot } from "../trie/trieCursorHelpers.ts";
import TrieFlusher from "../trie/TrieFlusher.ts";
import type FlushResult from "../trie/FlushResult.ts";
import type ArtifactStagingPort from "../../../ports/ArtifactStagingPort.ts";
import AddedDotWatermark from "./AddedDotWatermark.ts";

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
 * - `#tombstones`: the tombstones that an add can still meet. An add of such
 *   a dot arrives tombstoned under any element.
 * - `#unsettled`: the tombstones that an element other than the named one can
 *   hold live in the trie. Reads count them as tombstoned at once, without a
 *   scan. `settle` stores each one under the elements that hold it, with one
 *   leaf scan, before the final flush.
 *
 * While each add carries a dot of its own, only a dot that the named element
 * does not hold needs either set, so an ordinary remove costs no memory and
 * no scan. Stored history can also hold one dot on several elements (#1022).
 * When an add can repeat a dot, or the trie already held entries when it was
 * opened, every removed dot goes into both sets.
 */
export default class ShadowTrieORSet {
  readonly #cursor: TrieCursor;
  readonly #flusher: TrieFlusher;
  readonly #tombstones = new Set<string>();
  readonly #unsettled = new Set<string>();
  /** The elements that a settle has ended so far; a complete settle returns them. */
  readonly #ended: string[] = [];
  readonly #added = new AddedDotWatermark();
  #dotsCanRepeat: boolean;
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
    // An empty trie holds no entry, so there is nothing to repeat or to learn.
    this.#dotsCanRepeat = init.cursor.hasPersistedRoot();
    this.#tombstonesKnown = !this.#dotsCanRepeat;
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
    validateDot(dot);
    this.#dotsCanRepeat = this.#added.record(dot) || this.#dotsCanRepeat;
    await this.#learnTombstones();
    const encodedDot = Dot.encode(dot);
    if (!this.#tombstones.has(encodedDot)) {
      await this.#cursor.add(element, dot);
      return;
    }
    // An entry that holds the dot already holds it as this add would leave it.
    if (!heldDots(await this.#cursor.getElementState(element)).has(encodedDot)) {
      await this.#cursor.add(element, dot);
      await this.#cursor.removeElement(element, new Set([encodedDot]));
    }
    if (!this.#dotsCanRepeat) {
      // This is the one add of the dot, so no other element holds it.
      this.#unsettled.delete(encodedDot);
    }
  }

  async remove(observedDots: ReadonlySet<string>): Promise<void> {
    await this.#cursor.remove(observedDots);
    for (const encodedDot of observedDots) {
      this.#tombstones.add(encodedDot);
    }
  }

  /**
   * Tombstones the observed dots of a remove that names one element. A
   * remove can arrive before the add it observed (#1119), so each observed
   * dot that the element's entry does not hold yet is first reserved under
   * that entry. The tombstone then survives until the add arrives, as in
   * the in-memory ORSet, and the result does not depend on replay order.
   *
   * Another element can hold an observed dot (#1120), so the engine also
   * remembers each dot that one can hold as an unsettled tombstone.
   */
  async removeElement(element: string, observedDots: ReadonlySet<string>): Promise<void> {
    if (observedDots.size === 0) {
      return;
    }
    const held = heldDots(await this.#cursor.getElementState(element));
    // An unsettled dot of this entry is dead already, and `settle` reports it.
    const tombstoned = new Set([...observedDots].filter((dot) => held.has(dot) && !this.#unsettled.has(dot)));
    for (const encodedDot of [...observedDots].filter((dot) => !held.has(dot))) {
      if (await this.#reserve(element, encodedDot)) {
        tombstoned.add(encodedDot);
      }
    }
    await this.#cursor.removeElement(element, tombstoned);
    for (const encodedDot of tombstoned) {
      this.#remember(encodedDot, held.has(encodedDot));
    }
  }

  /** Reserves a dot that the element's entry does not hold; false when no add can carry it. */
  async #reserve(element: string, encodedDot: string): Promise<boolean> {
    const dot = decodeObservedDot(encodedDot);
    if (dot === null) {
      return false;
    }
    await this.#cursor.add(element, dot);
    return true;
  }

  /** Remembers a tombstone that another element can hold, now or after a later add. */
  #remember(encodedDot: string, heldByNamedElement: boolean): void {
    if (heldByNamedElement && !this.#dotsCanRepeat) {
      // The trie alone records this tombstone; a later repeated dot makes the engine learn it.
      this.#tombstonesKnown = false;
      return;
    }
    if (!this.#tombstones.has(encodedDot)) {
      this.#tombstones.add(encodedDot);
      this.#unsettled.add(encodedDot);
    }
  }

  /**
   * Gives the engine every tombstoned dot of the state that it starts from,
   * so that it does not scan the trie for them (#1120). The caller does this
   * before the first add or remove. The entries of a retained trie must hold
   * these tombstones already, as a settled flush leaves them.
   */
  adoptTombstones(encodedDots: Iterable<string>): void {
    for (const encodedDot of encodedDots) {
      this.#tombstones.add(encodedDot);
    }
    this.#tombstonesKnown = true;
  }

  /**
   * Stores each unsettled tombstone under every element that holds the dot,
   * and returns the elements that this leaves without a live dot. It scans
   * the leaves once, and only when a dot is unsettled. It can dirty pages, so
   * the caller settles before it counts the dirty pages of a final flush.
   *
   * The scan keeps no clean page. It calls `afterChangedLeaf` after each leaf
   * that it changes, so that the caller can flush the dirty pages and
   * `acceptFlush` them before the scan goes on (#1655). A settle that failed
   * can run again, and still returns the elements that the first run ended.
   */
  async settle(afterChangedLeaf: () => Promise<void> = keepDirtyPages): Promise<readonly string[]> {
    if (this.#unsettled.size === 0) {
      return [];
    }
    for await (const emptied of this.#cursor.tombstoneLeaves(this.#unsettled)) {
      this.#ended.push(...emptied);
      await afterChangedLeaf();
    }
    this.#unsettled.clear();
    this.#leafScans += 1;
    return this.#ended.splice(0);
  }

  /**
   * Leaf scans that this engine paid for tombstones (#1120): one to learn
   * the tombstones that only the trie records, and one for each `settle`
   * that had an unsettled dot.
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

  /** Pages in memory: see `TrieCursor.residentPageCount`. */
  residentPageCount(): number {
    return this.#cursor.residentPageCount();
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

  /** Reads the tombstones that only the trie records, before an add that can meet one of them. */
  async #learnTombstones(): Promise<void> {
    if (this.#tombstonesKnown || !this.#dotsCanRepeat) {
      return;
    }
    for await (const state of this.#cursor.drainElementStates()) {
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

/** A settle without a checkpoint: the dirty pages stay until the flush. */
function keepDirtyPages(): Promise<void> {
  return Promise.resolve();
}

/** The live and tombstoned dots of an entry, read once: each getter copies its set. */
function heldDots(state: ORSetElementState | null): ReadonlySet<string> {
  return state === null ? new Set<string>() : new Set([...state.dots, ...state.tombstonedDots]);
}
