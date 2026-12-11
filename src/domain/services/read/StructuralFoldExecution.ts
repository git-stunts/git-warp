import FoldReading from '../../api/FoldReading.ts';
import type StructuralObserver from '../../api/StructuralObserver.ts';
import type { WitnessTrace } from '../../api/StructuralObserver.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import OpticReceipt from '../../api/OpticReceipt.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConeEdgeRecord from '../cone/ConeEdgeRecord.ts';
import type { ConeRecord } from '../cone/ConeRecord.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { createStateReader } from '../state/StateReader.ts';
import { edgeVisible } from '../state/StateSerializer.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import { readStorage } from './ReadOperationalFailure.ts';
import ReadMeter from './ReadMeter.ts';

type Scope = {
  readonly reportDefect: (error: Error) => void;
  readonly question: StructuralObserver;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly receipt: ObservationReceipts;
  readonly budget: ReadBudget;
};

type FoldStep = ReturnType<StructuralObserver['start']>;
type WitnessFamily = 'node' | 'edge';

const FAMILIES: readonly WitnessFamily[] = ['node', 'edge'];

/** Left-folds projected live records in family and route order, pulling only as the consumer advances. */
export default class StructuralFoldExecution implements OpticExecution {
  readonly #scope: Scope;
  readonly #meter: ReadMeter;
  #inputBytes = 0;

  constructor(scope: Scope) {
    this.#scope = scope;
    this.#meter = new ReadMeter(Math.min(scope.budget.records, scope.budget.work), scope.budget.bytes);
  }

  reportDefect(error: Error): void { this.#scope.reportDefect(error); }
  cancelled() { return this.#scope.receipt.cancelled(this.#meter.spent, { bytes: this.#meter.bytes }); }
  failed(cause: string) { return this.#scope.receipt.failed(cause, { records: this.#meter.spent, bytes: this.#meter.bytes }); }
  #exhausted() { return this.#scope.receipt.exhausted(this.#meter.spent, undefined, this.#meter.bytes); }

  async *readings(cancelled: () => boolean): AsyncGenerator<FoldReading, OpticReceipt, undefined> {
    const update = this.#scope.question.start();
    for (const family of FAMILIES) {
      const terminal = yield* this.#walk(family, update, cancelled);
      if (terminal !== null) { return terminal; }
    }
    return this.#scope.receipt.completed(this.#meter.spent, { bytes: this.#meter.bytes });
  }

  async *#walk(family: WitnessFamily, update: FoldStep, cancelled: () => boolean): AsyncGenerator<FoldReading, OpticReceipt | null, undefined> {
    const { cone, basis } = this.#scope;
    const stream = cone.reader.walkFamily(basis.root, family, () => !cancelled() && this.#meter.charge(1));
    const failed = (cause: string): IteratorReturnResult<OpticReceipt> => ({ done: true, value: this.failed(cause) });
    const pull = () => readStorage(() => stream.next(), failed);
    try {
      let next = await pull();
      while (next.done !== true) {
        const reading = await this.#reading(next.value, update, cancelled);
        if (reading instanceof OpticReceipt) { return reading; }
        if (reading !== null) { yield reading; }
        next = await pull();
      }
      return this.#walkEnd(next.value);
    } finally {
      await stream.return('complete');
    }
  }

  #walkEnd(end: 'complete' | 'exhausted' | OpticReceipt): OpticReceipt | null {
    if (end instanceof OpticReceipt) { return end; }
    return end === 'exhausted' ? this.#exhausted() : null;
  }

  async #reading(record: ConeRecord, update: FoldStep, cancelled: () => boolean): Promise<FoldReading | OpticReceipt | null> {
    if (cancelled()) { return this.cancelled(); }
    const trace = await this.#trace(record);
    // Endpoint lookup can yield control after the family walk admits the edge.
    if (cancelled()) { return this.cancelled(); }
    if (trace === null) { return null; }
    if (trace instanceof OpticReceipt) { return trace; }
    return this.#emit(trace, update);
  }

  #emit(trace: WitnessTrace, update: FoldStep): FoldReading | OpticReceipt {
    if (!this.#admitsTrace(trace)) { return this.#exhausted(); }
    const reading = new FoldReading(update(Object.freeze(trace)));
    if (!this.#meter.chargeBytes(valueByteLength(reading.value))) { return this.#exhausted(); }
    return reading;
  }

  #admitsTrace(trace: WitnessTrace): boolean {
    this.#inputBytes += valueByteLength(trace);
    return this.#inputBytes <= this.#scope.budget.bytes;
  }

  async #trace(record: ConeRecord): Promise<WitnessTrace | OpticReceipt | null> {
    if (record instanceof ConeNodeRecord) { return this.#node(record); }
    return record instanceof ConeEdgeRecord ? await this.#edge(record) : null;
  }

  #node(record: ConeNodeRecord): WitnessTrace | null {
    const { question } = this.#scope;
    if (!record.isAlive() || !question.matches(record.nodeId)) { return null; }
    const props = createStateReader(hydrateConeState([record], [])).getNodeProps(record.nodeId);
    return { kind: 'node', subject: record.nodeId, ...question.projection(props ?? {}) };
  }

  async #edge(record: ConeEdgeRecord): Promise<WitnessTrace | OpticReceipt | null> {
    const { cone, basis } = this.#scope;
    if (!this.#admitsEdge(record)) { return null; }
    const ids = [...new Set([record.from, record.to])];
    if (!this.#meter.charge(ids.length)) { return this.#exhausted(); }
    const keys = ids.map(id => ConeRecordKey.forNode(id));
    const ends = await readStorage(() => cone.reader.records(basis.root, keys), cause => this.failed(cause));
    if (ends instanceof OpticReceipt) { return ends; }
    return this.#visibleEdge(record, ids, ends);
  }

  #visibleEdge(record: ConeEdgeRecord, ids: readonly string[], ends: ConeRecordSnapshot): WitnessTrace | null {
    const { question } = this.#scope;
    const state = hydrateConeState(ids.map(id => ends.node(id)), [record]);
    if (!edgeVisible(state, record.edgeKey)) { return null; }
    const { from, to, label } = record;
    const props = createStateReader(state).getEdgeProps(from, to, label);
    return { kind: 'edge', from, to, label, ...question.projection(props ?? {}) };
  }

  #admitsEdge(record: ConeEdgeRecord): boolean {
    const { question } = this.#scope;
    return record.isAlive() && question.matches(record.from) && question.matches(record.to);
  }
}
