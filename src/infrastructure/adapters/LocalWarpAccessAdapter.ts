import ReadBudget from '../../domain/api/ReadBudget.ts';
import WarpReadGrant from '../../domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../domain/api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../domain/api/WarpTraversalReadGrant.ts';
import WarpWriteGrant, { type WarpWriteBudget } from '../../domain/api/WarpWriteGrant.ts';
import type WarpWriteRequest from '../../domain/api/WarpWriteRequest.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import WarpAccessPort from '../../ports/WarpAccessPort.ts';

/** Explicit authority identifier recorded by `LocalWarpAccessAdapter`. */
export const LOCAL_PROCESS_AUTHORITY = 'local-process';

/** Bounded default read budget for single-principal local OS-process handles. */
export const DEFAULT_LOCAL_READ_BUDGET: ReadBudget = ReadBudget.of({
  records: 4096,
  bytes: 16 * 1024 * 1024,
  work: 100_000,
});

/** Bounded default write budget for single-principal local OS-process handles. */
export const DEFAULT_LOCAL_WRITE_BUDGET: WarpWriteBudget = Object.freeze({
  records: 4096,
  bytes: 16 * 1024 * 1024,
  work: 100_000,
});

/** Configurable bounded budgets for `LocalWarpAccessAdapter`. */
export type LocalWarpAccessAdapterOptions = {
  readonly readBudget?: ReadBudget;
  readonly writeBudget?: WarpWriteBudget;
};

/**
 * Explicit local OS-process `WarpAccessPort` adapter (#1454).
 *
 * Constructed only at the `Warp.openLocal()` boundary for single-principal local
 * tooling. Never use as a server-side or multi-tenant authentication boundary.
 */
export default class LocalWarpAccessAdapter extends WarpAccessPort {
  readonly #readBudget: ReadBudget;
  readonly #writeGrant: WarpWriteGrant;

  constructor(options: LocalWarpAccessAdapterOptions = {}) {
    super();
    const readBudget = options.readBudget ?? DEFAULT_LOCAL_READ_BUDGET;
    if (!(readBudget instanceof ReadBudget)) {
      throw new WarpError('LocalWarpAccessAdapter requires a ReadBudget', 'E_WARP_LOCAL_READ_BUDGET');
    }
    this.#readBudget = readBudget;
    this.#writeGrant = new WarpWriteGrant({
      authority: LOCAL_PROCESS_AUTHORITY,
      budget: options.writeBudget ?? DEFAULT_LOCAL_WRITE_BUDGET,
    });
    Object.freeze(this);
  }

  override authorizeWrite(_request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(this.#writeGrant);
  }

  override authorizeRead(
    request: WarpReadRequest,
  ): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    const budget = effectiveReadBudget(request.budget, this.#readBudget);
    if (request.aperture !== null) {
      return Promise.resolve(new WarpTraversalReadGrant({
        authority: LOCAL_PROCESS_AUTHORITY,
        budget,
        aperture: request.aperture,
      }));
    }
    return Promise.resolve(new WarpReadGrant({
      authority: LOCAL_PROCESS_AUTHORITY,
      budget,
    }));
  }
}

function effectiveReadBudget(requested: ReadBudget | null, limit: ReadBudget): ReadBudget {
  if (requested === null) {
    return limit;
  }
  return ReadBudget.of({
    records: Math.min(requested.records, limit.records),
    bytes: Math.min(requested.bytes, limit.bytes),
    work: Math.min(requested.work, limit.work),
  });
}
