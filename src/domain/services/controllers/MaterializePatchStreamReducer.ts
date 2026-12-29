import {
  applyFast,
  applyWithDiff,
  applyWithReceipt,
  cloneState,
  createEmptyState,
} from '../JoinReducer.ts';
import { PatchDiff, mergeDiffs } from '../../types/PatchDiff.ts';
import {
  MaterializePatchSummaryAccumulator,
  type MaterializePatchSummary,
} from './MaterializePatchSummary.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';
import type WarpState from '../state/WarpState.ts';
import type { PatchWithSha } from '../../capabilities/PatchCollector.ts';
import type { TickReceipt } from '../../types/TickReceipt.ts';
import type { MaterializeReduceOutput } from './MaterializeController.ts';
import type { ProvenanceIndex } from '../provenance/ProvenanceIndex.ts';

export type MaterializePatchStreamOptions = {
  receipts: boolean;
  wantDiff: boolean;
};

export type MaterializePatchStreamReduction = {
  readonly reduced: MaterializeReduceOutput;
  readonly summary: MaterializePatchSummary;
};

export type MaterializePatchStreamReduceInput = {
  readonly source: AsyncIterable<PatchWithSha>;
  readonly base: WarpState | undefined;
  readonly options: MaterializePatchStreamOptions;
  readonly provenanceBase?: ProvenanceIndex;
  /** The injected policy of the admission step for the base and each patch (#819 F-8, F-14; #1313). */
  readonly admission?: ReferenceAdmissionPolicy;
};

type StreamReduction = {
  readonly source: AsyncIterable<PatchWithSha>;
  readonly state: WarpState;
  readonly summary: MaterializePatchSummaryAccumulator;
  readonly admission: ReferenceAdmissionPolicy;
};

function initialState(base: WarpState | undefined, step: ReferenceAdmissionStep): WarpState {
  if (base === undefined) {
    return createEmptyState();
  }
  // A saved base (checkpoint, replay basis, cached snapshot) is admitted before the stream is read.
  step.admitState(base.references);
  return cloneState(base);
}

async function reduceWithReceipts(run: StreamReduction): Promise<MaterializePatchStreamReduction> {
  const receipts: TickReceipt[] = [];
  for await (const entry of run.source) {
    run.summary.record(entry);
    const result = applyWithReceipt(run.state, entry.patch, entry.sha, run.admission);
    receipts.push(result.receipt);
  }
  return { reduced: { state: run.state, receipts }, summary: run.summary.toSummary() };
}

async function reduceWithDiff(run: StreamReduction): Promise<MaterializePatchStreamReduction> {
  let diff = PatchDiff.empty();
  for await (const entry of run.source) {
    run.summary.record(entry);
    const result = applyWithDiff(run.state, entry.patch, entry.sha, run.admission);
    diff = mergeDiffs(diff, result.diff);
  }
  return { reduced: { state: run.state, diff }, summary: run.summary.toSummary() };
}

async function reducePlain(run: StreamReduction): Promise<MaterializePatchStreamReduction> {
  for await (const entry of run.source) {
    run.summary.record(entry);
    applyFast(run.state, entry.patch, entry.sha, run.admission);
  }
  return { reduced: { state: run.state }, summary: run.summary.toSummary() };
}

export default class MaterializePatchStreamReducer {
  static async reduce(input: MaterializePatchStreamReduceInput): Promise<MaterializePatchStreamReduction> {
    const step = ReferenceAdmissionStep.under(input.admission);
    const run: StreamReduction = {
      source: input.source,
      state: initialState(input.base, step),
      summary: new MaterializePatchSummaryAccumulator(input.provenanceBase),
      admission: step.policy,
    };

    if (input.options.receipts) {
      return await reduceWithReceipts(run);
    }
    if (input.options.wantDiff) {
      return await reduceWithDiff(run);
    }
    return await reducePlain(run);
  }
}
