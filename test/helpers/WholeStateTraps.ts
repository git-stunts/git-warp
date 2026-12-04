import CheckpointController from '../../src/domain/services/controllers/CheckpointController.ts';
import { PatchDiscovery } from '../../src/domain/services/controllers/PatchDiscovery.ts';
import CheckpointTailBasisLoader from '../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import RuntimeHost from '../../src/domain/RuntimeHost.ts';

/** One whole-state entry point: a prototype, the method name, and the name a hit reports. */
type TrapSite = { readonly target: object; readonly method: string; readonly label: string };

/** The whole-state reads a public write, `reconcile` or sweep must never reach (#1051, #1077). */
const SITES: readonly TrapSite[] = Object.freeze([
  { target: RuntimeHost.prototype, method: '_materializeGraph', label: 'RuntimeHost._materializeGraph' },
  { target: RuntimeHost.prototype, method: 'materialize', label: 'RuntimeHost.materialize' },
  { target: RuntimeHost.prototype, method: 'materializeCoordinate', label: 'RuntimeHost.materializeCoordinate' },
  { target: CheckpointController.prototype, method: 'createCheckpoint', label: 'CheckpointController.createCheckpoint' },
  { target: CheckpointTailBasisLoader.prototype, method: 'load', label: 'CheckpointTailBasisLoader.load' },
  { target: PatchDiscovery.prototype, method: 'loadPatchChainFromSha', label: 'PatchDiscovery.loadPatchChainFromSha' },
]);

/** The error a trap throws, so a caller can tell a trap hit from any other failure. */
export class WholeStateTrapHit extends Error {
  readonly site: string;

  constructor(site: string) {
    super(`trap: a write path reached ${site}`);
    this.name = 'WholeStateTrapHit';
    this.site = site;
  }
}

/**
 * Replaces each whole-state entry point with a trap that records its name and throws. It needs
 * no test runner, so a child process arms the same traps as the parent. `disarm` restores the
 * original methods.
 */
export default class WholeStateTraps {
  readonly hits: string[] = [];
  readonly #saved: { readonly site: TrapSite; readonly descriptor: PropertyDescriptor }[] = [];

  static arm(): WholeStateTraps {
    const traps = new WholeStateTraps();
    for (const site of SITES) {
      traps.#install(site);
    }
    return traps;
  }

  #install(site: TrapSite): void {
    const descriptor = Object.getOwnPropertyDescriptor(site.target, site.method);
    if (descriptor === undefined) {
      throw new Error(`No whole-state method ${site.label} to trap`);
    }
    this.#saved.push({ site, descriptor });
    const hits = this.hits;
    Object.defineProperty(site.target, site.method, {
      configurable: true,
      writable: true,
      value: function trapped(): never {
        hits.push(site.label);
        throw new WholeStateTrapHit(site.label);
      },
    });
  }

  disarm(): void {
    for (const { site, descriptor } of this.#saved.splice(0)) {
      Object.defineProperty(site.target, site.method, descriptor);
    }
  }
}
