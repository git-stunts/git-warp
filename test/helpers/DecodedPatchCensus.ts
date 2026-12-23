import { setImmediate as nextMacrotask } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type Patch from '../../src/domain/types/Patch.ts';
import type { ConeFeedJournal } from '../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import type { PatchCommitMessage } from '../../src/ports/CommitMessageCodecPort.ts';

/**
 * A journal that counts the patches it decodes and how many of them are still
 * reachable (#1512). It holds each patch only through a `WeakRef` and forces a
 * collection before it counts, so a patch counts only while other code keeps it.
 */
export default class DecodedPatchCensus implements ConeFeedJournal {
  readonly #inner: ConeFeedJournal;
  readonly #sampleEvery: number;
  readonly #decoded: Array<WeakRef<Patch>> = [];
  readonly #collect: () => void;
  #peakLive = 0;

  constructor(inner: ConeFeedJournal, options: { readonly sampleEvery: number }) {
    this.#inner = inner;
    this.#sampleEvery = options.sampleEvery;
    setFlagsFromString('--expose-gc');
    this.#collect = runInNewContext('gc');
  }

  get reads(): number {
    return this.#decoded.length;
  }

  get peakLive(): number {
    return this.#peakLive;
  }

  async readPatch(message: PatchCommitMessage): Promise<Patch> {
    if (this.#decoded.length % this.#sampleEvery === 0) {
      await this.sample();
    }
    const patch = await this.#inner.readPatch(message);
    this.#decoded.push(new WeakRef(patch));
    return patch;
  }

  /** Counts the reachable patches. A `WeakRef` pins its target until the current job ends, so this waits for the next one. */
  async sample(): Promise<void> {
    await nextMacrotask();
    this.#collect();
    const live = this.#decoded.filter((ref) => ref.deref() !== undefined).length;
    this.#peakLive = Math.max(this.#peakLive, live);
  }

  /** The heap that `count` more decodes of `message` hold, after a collection. */
  async heapBytesOf(message: PatchCommitMessage, count: number): Promise<number> {
    this.#collect();
    const before = process.memoryUsage().heapUsed;
    const held: Patch[] = [];
    for (let index = 0; index < count; index += 1) {
      held.push(await this.#inner.readPatch(message));
    }
    this.#collect();
    const bytes = process.memoryUsage().heapUsed - before;
    return held.length === count ? bytes : 0;
  }
}
