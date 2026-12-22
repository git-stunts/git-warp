import type { RefTargetsOptions } from '../../src/ports/RefPort.ts';

/**
 * The two single-ref reads that a hand-built ref double scripts. A bare `vi.fn()` that a test
 * did not script answers `undefined`.
 */
type ScriptedRefs = Readonly<{
  listRefs(prefix: string): Promise<string[]>;
  readRef(ref: string): Promise<string | null | undefined>;
}>;

/**
 * The one ref listing that a ref double's own `listRefs` and `readRef` answer together: each
 * listed ref with its target. A ref without a target is left out, as Git leaves out a ref it
 * cannot resolve.
 *
 * `RefPort.readRefTargets` reads every ref under a prefix at once (#1228). A double that
 * scripts `listRefs` and `readRef` uses this as its `readRefTargets`, so that the three reads
 * of one double never disagree.
 */
export default async function listedRefTargets(
  refs: ScriptedRefs,
  prefix: string,
  options?: RefTargetsOptions,
): Promise<ReadonlyMap<string, string>> {
  const targets = new Map<string, string>();
  for (const ref of await refs.listRefs(prefix)) {
    if (options?.maxEntries !== undefined && targets.size >= options.maxEntries) {
      break;
    }
    const target = await refs.readRef(ref);
    if (target !== null && target !== undefined) {
      targets.set(ref, target);
    }
  }
  return targets;
}
