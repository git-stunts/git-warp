/**
 * DiffCalculator — computes alive-ness transitions for an
 * ORSet/state pair, and finds the elements that hold a listed dot.
 *
 * Pure helpers — no state mutation. Used by the reducer's
 * applyWithDiff path and by ReceiptBuilder's *Remove outcome paths
 * (which share the same walk).
 *
 * The class exposes only static methods, so there is no instance state
 * or constructor-time freeze contract to satisfy here.
 *
 * @module domain/services/DiffCalculator
 */

import type ORSet from '../crdt/ORSet.ts';
import type WarpState from './state/WarpState.ts';
import type { MutablePatchDiff } from '../types/PatchDiff.ts';
import { decodeEdgeKey } from './KeyCodec.ts';

function holdsOneOf(dots: ReadonlySet<string>, targets: ReadonlySet<string>): boolean {
  for (const encodedDot of dots) {
    if (targets.has(encodedDot)) {
      return true;
    }
  }
  return false;
}

export default class DiffCalculator {
  /**
   * Yields each element that holds at least one of `observedDots` live, that
   * is, each element that a remove of these dots can end. Stored history can
   * hold one dot on several elements (#1022), so the walk reads every entry.
   * It reads none when each listed dot is tombstoned already.
   */
  static *holdersOfLiveDots(
    orset: ORSet,
    observedDots: Iterable<string>,
  ): IterableIterator<string> {
    const liveDots = new Set([...observedDots].filter((dot) => !orset.isTombstoned(dot)));
    if (liveDots.size === 0) {
      return;
    }
    for (const [element, dots] of orset.entriesIter()) {
      if (holdsOneOf(dots, liveDots)) {
        yield element;
      }
    }
  }

  /** The elements that a remove of `observedDots` can end, collected before the remove. */
  static aliveElementsForDots(
    orset: ORSet,
    observedDots: ReadonlySet<string>,
  ): Set<string> {
    return new Set(DiffCalculator.holdersOfLiveDots(orset, observedDots));
  }

  /**
   * Records removal only for nodes that were alive BEFORE the op AND
   * are dead AFTER. Mutates `diff.nodesRemoved`.
   */
  static collectNodeRemovals(
    diff: MutablePatchDiff,
    state: WarpState,
    aliveBeforeNodes: ReadonlySet<string> | undefined,
  ): void {
    if (!aliveBeforeNodes) { return; }
    for (const element of aliveBeforeNodes) {
      if (!state.nodeAlive.contains(element)) {
        diff.nodesRemoved.push(element);
      }
    }
  }

  /**
   * Records removal only for edges that were alive BEFORE the op AND
   * are dead AFTER. Mutates `diff.edgesRemoved`.
   */
  static collectEdgeRemovals(
    diff: MutablePatchDiff,
    state: WarpState,
    aliveBeforeEdges: ReadonlySet<string> | undefined,
  ): void {
    if (!aliveBeforeEdges) { return; }
    for (const edgeKey of aliveBeforeEdges) {
      if (!state.edgeAlive.contains(edgeKey)) {
        diff.edgesRemoved.push(decodeEdgeKey(edgeKey));
      }
    }
  }
}
