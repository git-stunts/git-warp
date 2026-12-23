import { expect } from 'vitest';
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import ConeWriterDivergedObstruction from '../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../src/domain/services/cone/ConeWriterPatches.ts';
import ConeRecoveryObstruction from '../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import type { EventId } from '../../src/domain/utils/EventId.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import Patch from '../../src/domain/types/Patch.ts';
import ConePatchFeedPort, {
  type ConeAncestryRange,
  type ConeNewestFirstWalk,
  type ConePatchRange,
  type ConePatchVisitRange,
  type WriterTipsOptions,
} from '../../src/ports/ConePatchFeedPort.ts';

/** Writer chains held in memory for cone tests; ranges are served from the chain after `fromSha`. */
export default class MemoryConeFeed extends ConePatchFeedPort {
  readonly chains = new Map<string, PatchEntry[]>();
  readonly ranges: Array<{ writerId: string; fromSha: string | null; toSha: string }> = [];
  diverged = new Set<string>();
  readonly #lane: string;
  #shas = 0;

  constructor(lane: string) {
    super();
    this.#lane = lane;
  }

  append(writer: string, ops: PatchOp[]): PatchEntry {
    const chain = this.chains.get(writer) ?? [];
    this.#shas += 1;
    const sha = `${writer.charCodeAt(1).toString(16)}${this.#shas.toString(16).padStart(38, '0')}`;
    const patchEntry = new PatchEntry({ patch: new Patch({ writer, lamport: chain.length + 1, context: {}, ops }), sha });
    chain.push(patchEntry);
    this.chains.set(writer, chain);
    return patchEntry;
  }

  override async writerTips(lane: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    expect(lane).toBe(this.#lane);
    const entries = [...this.chains].map(([writer, chain]): [string, string] => [writer, chain[chain.length - 1]?.sha ?? '']);
    const limited = options?.maxEntries === undefined ? entries : entries.slice(0, options.maxEntries);
    return new Map(limited);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    expect(lane).toBe(this.#lane);
    return this.chains.get(event.writerId)?.find((entry) => entry.sha === event.patchSha)
      ?? new ConeRecoveryObstruction(event, 'unavailable');
  }

  override async patchesAfter(
    _lane: string,
    writerId: string,
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    this.ranges.push({ writerId, fromSha: range.fromSha, toSha: range.toSha });
    if (this.diverged.has(writerId)) {
      return new ConeWriterDivergedObstruction({ writerId, foldedSha: range.fromSha, tipSha: range.toSha });
    }
    const slice = this.#slice(writerId, range);
    await visitSlice(slice, { ...range, visit: () => Promise.resolve(true) });
    return new ConeWriterPatches(writerId, slice);
  }

  override async visitPatchesAfter(
    _lane: string,
    writerId: string,
    range: ConePatchVisitRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.ranges.push({ writerId, fromSha: range.fromSha, toSha: range.toSha });
    if (this.diverged.has(writerId)) {
      return new ConeWriterDivergedObstruction({ writerId, foldedSha: range.fromSha, tipSha: range.toSha });
    }
    await visitSlice(this.#slice(writerId, range), range);
    return null;
  }

  override async visitNewestFirst(
    _lane: string,
    writerId: string,
    walk: ConeNewestFirstWalk,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.ranges.push({ writerId, fromSha: null, toSha: walk.toSha });
    if (this.diverged.has(writerId)) {
      return new ConeWriterDivergedObstruction({ writerId, foldedSha: null, tipSha: walk.toSha });
    }
    for (const entry of [...this.#slice(writerId, { fromSha: null, toSha: walk.toSha })].reverse()) {
      walk.onBeforeTraverse?.();
      walk.onBeforeDecode?.();
      if (!await walk.visit(entry)) {
        break;
      }
    }
    return null;
  }

  #slice(writerId: string, range: ConePatchRange): readonly PatchEntry[] {
    const chain = this.chains.get(writerId) ?? [];
    const start = range.fromSha === null ? 0 : chain.findIndex((entry) => entry.sha === range.fromSha) + 1;
    return chain.slice(start, chain.findIndex((entry) => entry.sha === range.toSha) + 1);
  }

  override async verifyAncestry(
    _lane: string,
    writerId: string,
    range: ConeAncestryRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    if (this.diverged.has(writerId)) {
      return new ConeWriterDivergedObstruction({ writerId, foldedSha: range.fromSha, tipSha: range.toSha });
    }
    if (range.fromSha === range.toSha) {
      return null;
    }
    const chain = this.chains.get(writerId) ?? [];
    const fromIdx = chain.findIndex((entry) => entry.sha === range.fromSha);
    const toIdx = chain.findIndex((entry) => entry.sha === range.toSha);
    const walkStart = fromIdx >= 0 ? fromIdx + 1 : 0;
    const walkCount = toIdx >= walkStart ? toIdx - walkStart + 1 : 0;
    for (let i = 0; i < walkCount; i += 1) {
      range.onBeforeTraverse?.();
    }
    return fromIdx >= 0 && toIdx >= fromIdx
      ? null
      : new ConeWriterDivergedObstruction({ writerId, foldedSha: range.fromSha, tipSha: range.toSha });
  }
}

/** Traverses the whole slice, then decodes and visits one patch at a time, as the Git feed does. */
async function visitSlice(slice: readonly PatchEntry[], range: ConePatchVisitRange): Promise<void> {
  slice.forEach(() => range.onBeforeTraverse?.());
  for (const entry of slice) {
    range.onBeforeDecode?.();
    if (!await range.visit(entry)) {
      return;
    }
  }
}
