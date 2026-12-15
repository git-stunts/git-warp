import WarpCompositionOverrides, { type WarpCompositionOverrideOptions } from '../application/WarpCompositionOverrides.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';

/**
 * Replaces capabilities for the Warps that later open with `access`: the clock, the
 * attempt-id source, the entropy source for `warp.id()` (#1450), the retention slot
 * limit, the writer limit (#1329), the sweep page of pending write attempts (#1341),
 * the fixture selection directory bucket capacity (#1347), and a wrapper around custody (#1249).
 * It refuses an access value that is not a `WarpAccessPort` (`E_WARP_COMPOSITION_ACCESS`)
 * and options it cannot use (`E_WARP_COMPOSITION_OVERRIDES`). A later call for the same
 * access replaces the earlier one. Warps that are already open keep what they composed.
 */
export function overrideWarpComposition(access: WarpAccessPort, options: WarpCompositionOverrideOptions): void {
  WarpCompositionOverrides.record(access, new WarpCompositionOverrides(options));
}
