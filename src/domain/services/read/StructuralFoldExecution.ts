import FoldReading from '../../api/FoldReading.ts';
import type StructuralObserver from '../../api/StructuralObserver.ts';
import type { WitnessTrace } from '../../api/StructuralObserver.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConeEdgeRecord from '../cone/ConeEdgeRecord.ts';
import type { ConeRecord } from '../cone/ConeRecord.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { createStateReader } from '../state/StateReader.ts';
import { edgeVisible } from '../state/StateSerializer.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import ReadMeter from './ReadMeter.ts';

type Scope = {
  readonly question: StructuralObserver;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly receipt: ObservationReceipts;
  readonly budget: ReadBudget;
};

const FAMILIES: readonly ('node' | 'edge')[] = ['node', 'edge'];

/** Left-folds projected live records in family and route order, pulling only as the consumer advances. */
export default class StructuralFoldExecution implements OpticExecution {
  readonly #scope: Scope;
  readonly #meter: ReadMeter;
  #inputBytes = 0;

  constructor(scope: Scope) {
    this.#scope = scope;
    this.#meter = new ReadMeter(Math.min(scope.budget.records, scope.budget.work), scope.budget.bytes);
  }

  cancelled() { return this.#scope.receipt.cancelled(this.#meter.spent, { bytes: this.#meter.bytes }); }
  failed(cause: string) { return this.#scope.receipt.failed(cause, { records: this.#meter.spent, bytes: this.#meter.bytes }); }
  #exhausted() { return this.#scope.receipt.exhausted(this.#meter.spent, undefined, this.#meter.bytes); }

  async *readings(cancelled: () => boolean): AsyncGenerator<FoldReading, OpticReceipt, undefined> {
    const { question, cone, basis, receipt } = this.#scope;
    const update = question.start();
    for (const family of FAMILIES) {
      const stream = cone.reader.walkFamily(basis.root, family, () => !cancelled() && this.#meter.charge(1));
      try {
        let next = await stream.next();
        while (!next.done) {
          if (cancelled()) { return this.cancelled(); }
          const trace = await this.#trace(next.value);
          if (trace instanceof ReadBudgetExhausted) { return this.#exhausted(); }
          if (trace !== null) {
            if (!this.#admitsTrace(trace)) { return this.#exhausted(); }
            const reading = new FoldReading(update(Object.freeze(trace)));
            if (!this.#meter.chargeBytes(valueByteLength(reading.value))) { return this.#exhausted(); }
            yield reading;
          }
          next = await stream.next();
        }
        if (next.value === 'exhausted') { return this.#exhausted(); }
      } finally {
        await stream.return('complete');
      }
    }
    return receipt.completed(this.#meter.spent, { bytes: this.#meter.bytes });
  }

  #admitsTrace(trace: WitnessTrace): boolean {
    this.#inputBytes += valueByteLength(trace);
    return this.#inputBytes <= this.#scope.budget.bytes;
  }

  async #trace(record: ConeRecord): Promise<WitnessTrace | ReadBudgetExhausted | null> {
    const { question, cone, basis } = this.#scope;
    if (record instanceof ConeNodeRecord) {
      if (!record.isAlive() || !question.matches(record.nodeId)) { return null; }
      const props = createStateReader(hydrateConeState([record], [])).getNodeProps(record.nodeId);
      return { kind: 'node', subject: record.nodeId, ...question.projection(props ?? {}) };
    }
    if (!(record instanceof ConeEdgeRecord) || !record.isAlive() || !question.matches(record.from) || !question.matches(record.to)) { return null; }
    const ids = [...new Set([record.from, record.to])];
    if (!this.#meter.charge(ids.length)) { return ReadBudgetExhausted.INSTANCE; }
    const ends = await cone.reader.records(basis.root, ids.map(id => ConeRecordKey.forNode(id)));
    const state = hydrateConeState(ids.map(id => ends.node(id)), [record]);
    if (!edgeVisible(state, record.edgeKey)) { return null; }
    const { from, to, label } = record;
    const props = createStateReader(state).getEdgeProps(from, to, label);
    return { kind: 'edge', from, to, label, ...question.projection(props ?? {}) };
  }
}
