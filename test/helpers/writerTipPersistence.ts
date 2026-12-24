import { vi } from 'vitest';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';

/**
 * A persistence double whose one ref listing answers these writer tips of `graph`: writer id → tip.
 *
 * The runtime reads its frontier from that listing alone (#1228). `readRef` and `listRefs`
 * answer nothing here, so a test that passes this double also shows that the frontier does
 * not come from a read for each writer.
 */
export default function writerTipPersistence(graph: string, tips: Readonly<Record<string, string>> = {}) {
  const targets = Object.entries(tips).map(([writerId, tip]) => [buildWriterRef(graph, writerId), tip] as const);
  return {
    readRef: vi.fn<(ref: string) => Promise<string | null>>().mockResolvedValue(null),
    listRefs: vi.fn<(prefix: string) => Promise<string[]>>().mockResolvedValue([]),
    readRefTargets: vi.fn(async (prefix: string): Promise<ReadonlyMap<string, string>> => (
      new Map(targets.filter(([ref]) => ref.startsWith(prefix)))
    )),
  };
}
