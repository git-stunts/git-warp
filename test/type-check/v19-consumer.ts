/** v21 root consumer contract -- compile-only. Writes go through Warp; Optic reads node presence and properties, and generated Observers keep the legacy Runtime path until the rest of #1052. */

import {
  GitStorage,
  Optic,
  RetainedWriteReceipt,
  RetentionStoreOpenError,
  Runtime,
  Warp,
  WarpAccessDenied,
  WarpAccessPort,
  WarpAddress,
  WriteHistoryCorruptError,
  WriteHistoryUnavailableError,
  type ContentMetadataInput,
  type StagedContent,
  type EntityAdmission,
  type Evidence,
  type Intent,
  type Lane,
  type ObservedWarp,
  type Observation,
  type Observer,
  type OpticObservation,
  type OpticReceipt,
  type Purpose,
  type Reading,
  type Receipt,
  type RuntimeOpenOptions,
  type SupportReport,
  type Tick,
  type WriteIntentInput,
  type WriteReceipt,
} from '../../index.ts';
// @ts-expect-error The root removed the legacy ObservationReceipt type.
type RemovedObservationReceipt = import('../../index.ts').ObservationReceipt;

import { users } from '../fixtures/generated-sdk/users.generated.ts';
import { intent as buildIntent } from '../../advanced.ts';

declare const access: WarpAccessPort;
const warp: Warp = await Warp.open(WarpAddress.of(GitStorage.root(), 'events'), access);
const intent: Intent = users.intents.assignRole({
  subject: 'user:alice',
  role: 'admin',
});
const write: WriteReceipt = await warp.as('agent-1').execute(intent);
const intents: Intent[] = [intent, intent];
const writeInput: WriteIntentInput = intents;
const atomicWrite: WriteReceipt = await warp.as('agent-1').execute(writeInput);
if (write instanceof RetainedWriteReceipt) {
  const subject: string | undefined = write.occurrences[0]?.subject;
  void subject;
  void write.coordinate.toString();
}
/** What a caller does with a rejected `execute()`, told apart by class from the package root alone (#1111). */
function onRejection(rejection: Error): 'never-retry' | 'correct-first' | 'may-retry' | 'report' {
  if (rejection instanceof WriteHistoryCorruptError) {
    const corruption: Error = rejection.cause;
    void corruption;
    return 'never-retry';
  }
  if (rejection instanceof RetentionStoreOpenError) {
    const failure: Error | undefined = rejection.cause;
    void failure;
    return rejection.refusal === 'policy-mismatch' ? 'correct-first' : 'may-retry';
  }
  return rejection instanceof WriteHistoryUnavailableError ? 'may-retry' : 'report';
}
const handled: WriteReceipt | 'never-retry' | 'correct-first' | 'may-retry' | 'report' = await warp.as('agent-1').execute(intent).catch(onRejection);
void handled;
// @ts-expect-error The attempt journal's error is internal: an unavailable journal gives an unpublished receipt.
type InternalJournalError = import('../../index.ts').WriteAttemptJournalUnavailableError;
declare const entityAdmission: EntityAdmission;

const options: RuntimeOpenOptions = { at: '.', writer: 'agent-1' };
const runtime: Runtime = await Runtime.open(options);
const lane: Lane = await runtime.lane('events');
const observer: Observer<string> = users.observers.roleOf({ subject: 'user:alice' });
const observation: Observation<string> = lane.observe(observer);
const emitted: Reading<string> = await observation.one();
const support: SupportReport = emitted.support;
const observationReceipt = await observation.receipt;
const receipt: Receipt = observationReceipt;
const evidence: Evidence | undefined = observationReceipt.evidence;
const manyObservation: Observation<string> = lane.observe(users.observers.rolesOf({
  subjects: ['user:alice', 'user:bob'],
}));
for await (const reading of manyObservation) {
  const value: string = reading.value;
  void value;
}
const manyReceipt = await manyObservation.receipt;

// @ts-expect-error Runtime does not expose transitional timelines.
await runtime.timeline('events');

// @ts-expect-error Lane has no writes in v21; write through Warp.
await lane.write(intent);

// @ts-expect-error Runtime has no forks in v21.
await runtime.fork(lane, { name: 'draft' });

// @ts-expect-error Lane observations require a runtime-backed Observer.
lane.observe({ id: 'loose-plan' });

// @ts-expect-error Observation receipts carry status, not admission outcome.
observationReceipt.outcome;

// @ts-expect-error Entity admissions expose only their named domain fields.
entityAdmission['arbitraryField'];

const readingTick: Tick | undefined = emitted.coordinate.tick;

void atomicWrite;
void readingTick;
void evidence;
void emitted.coordinate;
void emitted.witnessRefs;
void support;
void receipt;
void manyReceipt;
await runtime.close();
await warp.close();

/** Portable staging metadata is available without importing storage implementation types. */
async function stageContent(content: string, metadata: ContentMetadataInput): Promise<StagedContent | null> {
  const staged = await warp.as('agent-1').stage(content, metadata);
  if (staged instanceof WarpAccessDenied) {
    return null;
  }
  await warp.as('agent-1').execute([
    buildIntent.node.attachContent({ subject: 'document', content: staged }),
    buildIntent.edge.attachContent({ from: 'document', to: 'related', label: 'links', content: staged }),
    buildIntent.node.clearContent({ subject: 'document' }),
    buildIntent.edge.clearContent({ from: 'document', to: 'related', label: 'links' }),
  ]);
  // @ts-expect-error Attachment writes require a staged value, not raw bytes.
  buildIntent.node.attachContent({ subject: 'document', content: new Uint8Array([1]) });
  // @ts-expect-error An edge attachment requires its complete owner identity.
  buildIntent.edge.attachContent({ from: 'document', content: staged });
  // @ts-expect-error Staged metadata is immutable.
  staged.size = 42;
  return staged;
}

async function readContent(lane: Lane): Promise<void> {
  const { createNodeContentObserver, createEdgeContentObserver } = await import('@git-stunts/git-warp/advanced');
  const node = await lane.observe(createNodeContentObserver({ subject: 'document' })).one();
  const edge = await lane.observe(createEdgeContentObserver({ from: 'document', to: 'related', label: 'links' })).one();
  for (const reading of [node, edge]) {
    if (reading.value === null) { continue; }
    const stream: AsyncIterable<Uint8Array> = reading.value.open();
    const size: number | null = reading.value.size;
    void stream;
    void size;
    // @ts-expect-error Public content has no eager byte getter.
    reading.value.bytes();
  }
}

void stageContent;
void readContent;

/** Optic reads (#1052): a view runs no question itself, so every read passes the builder's checks. */
async function readOptic(view: ObservedWarp, purpose: Purpose): Promise<void> {
  const observation: OpticObservation = await Optic(view).forPurpose(purpose).node('user:alice').prop('role').read();
  const receipt: OpticReceipt = await observation.receipt;
  void receipt;
  // @ts-expect-error ObservedWarp has no run(); read through Optic(view).
  await view.run({ purpose, budget: null, question: { subject: '', key: null } });
}

void readOptic;
