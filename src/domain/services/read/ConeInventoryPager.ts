import type { ApiRuntimeContext } from '../../api/ApiRuntimeContext.ts';
import CompleteCoverage from '../../api/CompleteCoverage.ts';
import type EntityAdmission from '../../api/EntityAdmission.ts';
import { entityOccurrenceId } from '../../api/EntityOccurrence.ts';
import type RetainedEntityAdmission from '../../entity/RetainedEntityAdmission.ts';
import type MeteredAdmissionInventory from '../../entity/MeteredAdmissionInventory.ts';
import { projectEntityAdmission } from '../../entity/projectEntityAdmission.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';
import readingByteSize from './ReadingByteSize.ts';

/** Emits admissions in merge order and carries their ordinal across pages at the same basis. */
export default class ConeInventoryPager extends ReadPager<number> {
  readonly #inventory: MeteredAdmissionInventory;
  readonly #graph: string;
  readonly #createId: ApiRuntimeContext['createOpaqueId'];

  constructor(inventory: MeteredAdmissionInventory, graph: string, createId: ApiRuntimeContext['createOpaqueId']) {
    super();
    this.#inventory = inventory;
    this.#graph = graph;
    this.#createId = createId;
  }

  async *page(from: number, size: number, meter: ReadMeter): AsyncGenerator<EntityAdmission, PageEnd<number>, undefined> {
    let ordinal = from;
    while (ordinal - from < size) {
      const retained = await this.#inventory.next(meter);
      if (retained instanceof ReadBudgetStop) { return new ReadBudgetStop(ordinal); }
      if (retained === null) { return CompleteCoverage.INSTANCE; }
      const admission = await this.#project(retained, ordinal);
      if (!meter.chargeBytes(readingByteSize(admission))) { return new ReadBudgetStop(ordinal); }
      ordinal++;
      yield admission;
    }
    return this.#end(ordinal);
  }

  #end(ordinal: number): number | CompleteCoverage {
    return this.#inventory.hasRemaining ? ordinal : CompleteCoverage.INSTANCE;
  }

  async #project(retained: RetainedEntityAdmission, ordinal: number): Promise<EntityAdmission> {
    const event = retained.eventId;
    const occurrenceId = entityOccurrenceId(this.#graph, [event.lamport, event.writerId, event.patchSha, event.opIndex]);
    return await projectEntityAdmission(retained, { occurrenceId, ordinal }, this.#createId);
  }
}
