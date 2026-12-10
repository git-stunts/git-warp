/**
 * v19 explicit subpath consumer fixture -- compile-only.
 *
 * Advanced, charts, diagnostics, and testing imports stay reachable only from
 * their named expert surfaces.
 */

import {
  Optic as publicOptic,
  EntityAdmission,
  FoldReading,
  OpticContentReading,
  OpticEdgeReading,
  OpticReading,
  type ObservedWarp,
  type Purpose,
  type Intent,
  type Lane,
  type Observer,
} from '../../index.ts';
import {
  captureCoordinate,
  Coordinate,
  createObserver,
  intent,
  Optic,
  reading,
  type Witness,
} from '../../advanced.ts';
import { graph, GraphNeighborhoodChart, type GraphNeighborhoodOptions } from '../../charts.ts';
import {
  inspectReceipt,
  type ReceiptInspection,
  type ReceiptSubstrateInspection,
} from '../../diagnostics.ts';
import {
  createRuntimeHarness,
  overrideWarpComposition,
  type RuntimeHarness,
  type RuntimeHarnessOptions,
  type WarpCompositionOverrideOptions,
} from '../../testing.ts';
import type { WarpAccessPort } from '../../index.ts';

declare const observed: ObservedWarp;
declare const purpose: Purpose;
const contentRead = await publicOptic(observed).forPurpose(purpose).node('user:alice').content().read();
for await (const answer of contentRead) {
  if (answer instanceof OpticReading) {
    const subject: string = answer.subject;
    void subject;
  } else if (answer instanceof OpticEdgeReading) {
    const label: string = answer.label;
    void label;
  } else if (answer instanceof OpticContentReading) {
    const id: string | undefined = answer.attachment?.id;
    void id;
  } else if (answer instanceof EntityAdmission) {
    const id: string = answer.occurrence.id;
    void id;
  } else if (answer instanceof FoldReading) {
    const emission: FoldReading['value'] = answer.value;
    void emission;
  } else {
    const exhaustive: never = answer;
    void exhaustive;
  }
}

declare const lane: Lane;
const coordinate: InstanceType<typeof Coordinate> = await captureCoordinate(lane);
const optic: InstanceType<typeof Optic> = coordinate.optic();
const node = await optic.node('user:alice').read();
const witness: Witness = node.readIdentity;
const advancedIntent: Intent = intent.property.set({
  subject: 'user:alice',
  key: 'role',
  value: 'admin',
});
const allocatedEntityIntent: Intent = intent.entity.addAuto({
  namespace: 'entry',
  properties: { kind: 'capture', capturedAt: '2026-08-03T20:00:00.000Z' },
});
const advancedObserver: Observer<string> = createObserver(
  'users.role-of',
  reading.property({ subject: 'user:alice', key: 'role' }),
  (value) => {
    if (typeof value !== 'string') {
      throw new TypeError('users.role-of expected a string');
    }
    return value;
  }
);
declare const receipt: Parameters<typeof inspectReceipt>[0];
const inspection: ReceiptInspection = inspectReceipt(receipt);
const inspectedLane: string = inspection.lane;
const substrate: ReceiptSubstrateInspection = inspection.substrate;
const neighborhoodOptions: GraphNeighborhoodOptions = {
  around: 'user:alice',
  direction: 'both',
  limit: 100,
};
const neighborhood = lane.observe(graph.neighborhood(neighborhoodOptions));
const chart: GraphNeighborhoodChart = (await neighborhood.one()).value;
const isRuntimeChart: boolean = chart instanceof GraphNeighborhoodChart;
const harnessOptions: RuntimeHarnessOptions = { writer: 'agent-1' };
const harness: RuntimeHarness = await createRuntimeHarness(harnessOptions);
declare const access: WarpAccessPort;
const overrideOptions: WarpCompositionOverrideOptions = { attempts: () => 'a'.repeat(32), clock: () => 1, limit: 4 };
overrideWarpComposition(access, overrideOptions);
// @ts-expect-error the attempt source is a function that returns each id as text.
overrideWarpComposition(access, { attempts: 'a'.repeat(32) });

// @ts-expect-error receipt inspection accepts no storage composition option.
inspectReceipt(receipt, { storage: null });

// @ts-expect-error diagnostic projections use canonical Lane vocabulary.
inspection.timeline;

await harness.close();
void optic;
void witness;
void advancedIntent;
void allocatedEntityIntent;
void advancedObserver;
void inspection;
void inspectedLane;
void substrate;
void chart;
void isRuntimeChart;
