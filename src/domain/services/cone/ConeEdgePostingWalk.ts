import type EdgePostingAddress from '../../retained/EdgePostingAddress.ts';
import EdgePostingBucket from '../../retained/EdgePostingBucket.ts';
import type EdgePostingBranch from '../../retained/EdgePostingBranch.ts';
import EdgePostingRoute from '../../retained/EdgePostingRoute.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import { readPostingNode, requirePostingNode } from './ConeEdgePostingNodes.ts';
import type { ConeEdgePostingRecord } from './ConeEdgePostingRecord.ts';
import type { EdgePostingRecordSource } from './EdgePostingRecordSource.ts';

/** Where a walk resumes: after the edge `edgeKey`, whose route in the list is `route`. */
type Bound = { readonly edgeKey: string; readonly route: EdgePostingRoute };

/**
 * Reads the live edges of one edge posting list in edge key order (#1437),
 * one record at a time. It opens a record only when the walk reaches it, so
 * a reader that stops early pays for what it read. It skips a child slot
 * with no live edge, and every slot before the resume position, without
 * opening it. Each opened child must hold the counts its fork gives it.
 */
export default class ConeEdgePostingWalk {
  readonly #source: EdgePostingRecordSource;

  constructor(source: EdgePostingRecordSource) {
    this.#source = source;
    Object.freeze(this);
  }

  /** The keys of the live edges of the list rooted at `root`, after `afterEdgeKey` when it is not null. */
  async *live(root: EdgePostingAddress, afterEdgeKey: string | null): AsyncGenerator<string, void, undefined> {
    const node = readPostingNode(await this.#source([root.key()]), root);
    if (node !== null) {
      yield* this.#node(node, afterEdgeKey === null ? null : { edgeKey: afterEdgeKey, route: EdgePostingRoute.of(root.list, root.list.positionOf(afterEdgeKey)) });
    }
  }

  async *#node(node: ConeEdgePostingRecord, bound: Bound | null): AsyncGenerator<string, void, undefined> {
    if (node instanceof EdgePostingBucket) {
      yield* liveEntries(node, bound);
      return;
    }
    for (const slot of openSlots(node, bound)) {
      const address = node.fork.child(slot.digit);
      const expected = { entries: node.entriesAt(slot.digit), live: node.liveAt(slot.digit) };
      yield* this.#node(requirePostingNode(await this.#source([address.key()]), address, expected), slot.bound);
    }
  }
}

/** The child slots of `branch` that a walk opens, in route order: each holds a live edge and is not before the resume position. */
function openSlots(branch: EdgePostingBranch, bound: Bound | null): { readonly digit: number; readonly bound: Bound | null }[] {
  const within = boundWithin(branch, bound);
  if (within === 'before') {
    return [];
  }
  const first = within === null ? 0 : within.route.digitAt(branch.fork.path.length);
  return branch.digits()
    .filter((digit) => digit >= first && branch.liveAt(digit) > 0)
    .map((digit) => ({ digit, bound: digit === first ? within : null }));
}

function* liveEntries(bucket: EdgePostingBucket, bound: Bound | null): Generator<string, void, undefined> {
  for (const entry of bucket.entries) {
    if (entry.live && (bound === null || compareStrings(entry.edgeKey, bound.edgeKey) > 0)) {
      yield entry.edgeKey;
    }
  }
}

/**
 * How the resume position lies to the edges below `branch`: inside its fork
 * (the bound), before all of them (null), or after all of them (`before`,
 * the edges are before the position). Routes order as their edge keys do.
 */
function boundWithin(branch: EdgePostingBranch, bound: Bound | null): Bound | null | 'before' {
  if (bound === null) {
    return null;
  }
  const fork = branch.fork.path;
  const prefix = bound.route.digits.slice(0, fork.length);
  if (prefix === fork) {
    return bound;
  }
  return compareStrings(fork, prefix) < 0 ? 'before' : null;
}
