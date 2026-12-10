import type ConeBasis from '../services/cone/ConeBasis.ts';
import type ConeReader from '../services/cone/ConeReader.ts';
import ReadBudgetStop from '../services/read/ReadBudgetStop.ts';
import type ReadMeter from '../services/read/ReadMeter.ts';
import ConeAdmissionMerge, { type ConeAdmissionChain } from './ConeAdmissionMerge.ts';
import ConeEntityAdmissionInventory from './ConeEntityAdmissionInventory.ts';
import type RetainedEntityAdmission from './RetainedEntityAdmission.ts';

/** A fixed-basis merge with one buffered head per writer and a fresh meter per page. */
export default class MeteredAdmissionInventory {
  readonly #reader: ConeReader;
  readonly #basis: ConeBasis;
  #chains: readonly ConeAdmissionChain[] | null = null;
  #merge: ConeAdmissionMerge | null = null;

  constructor(reader: ConeReader, basis: ConeBasis) {
    this.#reader = reader;
    this.#basis = basis;
  }

  get hasRemaining(): boolean {
    return this.#merge?.hasRemaining ?? this.#basis.frontier.writerCount > 0;
  }

  async next(meter: ReadMeter): Promise<RetainedEntityAdmission | ReadBudgetStop<MeteredAdmissionInventory> | null> {
    if (this.#merge === null) {
      if (this.#chains === null) {
        if (!meter.charge(this.#basis.frontier.writerCount)) { return new ReadBudgetStop(this); }
        this.#chains = await new ConeEntityAdmissionInventory({ reader: this.#reader }).readChains(this.#basis, null);
      }
      const heads = this.#chains.reduce((count, chain) => count + Number(chain.remaining > 0), 0);
      if (!meter.charge(heads)) { return new ReadBudgetStop(this); }
      this.#merge = await ConeAdmissionMerge.open({ reader: this.#reader, root: this.#basis.root, page: 1, chains: this.#chains });
      this.#chains = null;
    }
    if (!meter.charge(this.#merge.nextReadCost)) { return new ReadBudgetStop(this); }
    return await this.#merge.next();
  }
}
