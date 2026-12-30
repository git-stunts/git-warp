/**
 * One graph with an owned attach in its stored history, and every replay of a
 * runtime host that reduces that history (#1313, #1643). The two suites that
 * use it differ only in the production gate and the policy of the host.
 */
import { assert } from 'vitest';
import DotMint from '../../../../src/domain/crdt/DotMint.ts';
import RuntimeHost from '../../../../src/domain/RuntimeHost.ts';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { PatchBuilder } from '../../../../src/domain/services/PatchBuilder.ts';
import { ProvenanceIndex } from '../../../../src/domain/services/provenance/ProvenanceIndex.ts';
import type ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryRuntimeHostProduct } from '../../../helpers/MemoryRuntimeHost.ts';
import { node, OPEN_GATE, SLOT_NAME } from '../graph/reference/referenceAttachHarness.ts';

const GRAPH = 'host-admission';
const ALICE = 'user:alice';
const BOB = 'user:bob';
const OWNER_WRITER = 'mallory';

/** A stored history: `seed` adds alice, then `mallory` attaches an owned reference to alice. */
export type OwnedHistory = { readonly persistence: InMemoryGraphAdapter; readonly seedSha: string; readonly attachSha: string };

export async function openHost(persistence: InMemoryGraphAdapter, referenceAdmission?: ReferenceAdmissionPolicy): Promise<RuntimeHost> {
  const runtime = await openMemoryRuntimeHostProduct({
    persistence, graphName: GRAPH, writerId: 'seed', checkpointPolicy: null,
    ...(referenceAdmission === undefined ? {} : { referenceAdmission }),
  });
  assert(runtime instanceof RuntimeHost);
  return runtime;
}

export async function ownedHistory(): Promise<OwnedHistory> {
  const persistence = new InMemoryGraphAdapter();
  const host = await openHost(persistence);
  const seedSha = await host.patch((patch) => { patch.addNode(ALICE); });
  const observed = reducePatches(await host._loadPatchChainFromSha(seedSha));
  const attachSha = await new PatchBuilder({
    persistence, graphName: GRAPH, writerId: OWNER_WRITER, lamport: 2, versionVector: observed.observedFrontier.clone(),
    dotMint: DotMint.after(OWNER_WRITER, 0), getCurrentState: () => observed, expectedParentSha: null,
    patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  }).attachReference(node(ALICE), SLOT_NAME, owned('team/child')).commit();
  return { persistence, seedSha, attachSha };
}

/** Gives `host` a clean cached state, so only the replay under test decides admission. */
function withEmptyCache(host: RuntimeHost): void {
  host._cachedState = WarpState.empty();
  host._stateDirty = false;
}

async function slice(host: RuntimeHost, history: OwnedHistory, receipts: boolean): Promise<number> {
  withEmptyCache(host);
  host._provenanceIndex = new ProvenanceIndex()
    .addPatch(history.seedSha, [], [ALICE])
    .addPatch(history.attachSha, [], [ALICE]);
  return (await host.materializeSlice(ALICE, { receipts })).state.references.facts().size;
}

/** Runs the hook that applies a committed patch to the cached state. */
async function commitHook(host: RuntimeHost, history: OwnedHistory): Promise<number> {
  withEmptyCache(host);
  const [attach] = await host._loadPatchChainFromSha(history.attachSha);
  assert(attach !== undefined);
  await host._onPatchCommitted(OWNER_WRITER, attach);
  return host._cachedState?.references.facts().size ?? 0;
}

type HostReplay = (host: RuntimeHost, history: OwnedHistory) => Promise<number>;

/** Each replay answers the number of owned attaches it admitted; it is 1 for this history. */
export const HOST_REPLAYS: Readonly<Record<string, HostReplay>> = {
  'strand replay': async (host) => {
    await host.createStrand({ strandId: 'plain' });
    return (await host._strandController._materializeStrandRead('plain')).state.references.facts().size;
  },
  'strand replay with receipts': async (host) => {
    await host.createStrand({ strandId: 'receipts' });
    return (await host._strandController._materializeStrandRead('receipts', { receipts: true })).state.references.facts().size;
  },
  'provenance slice': async (host, history) => await slice(host, history, false),
  'provenance slice with receipts': async (host, history) => await slice(host, history, true),
  'conflict analysis': async (host) => {
    // The analysis answers no state; it completes only when each patch got its receipt.
    await host.analyzeConflicts();
    return 1;
  },
  'temporal always': async (host) => Number(await host.temporal.always(ALICE, () => true)),
  'temporal eventually': async (host) => Number(!await host.temporal.eventually(ALICE, () => false)),
  'commit hook': commitHook,
  'commit hook with audit receipts': async (host, history) => {
    host._auditService = Object.assign(Object.create(null), { commit: async () => await Promise.resolve(null) });
    return await commitHook(host, history);
  },
};

/** The hosts that a host opens for itself, and must give its own policy (#1643). */
export const DERIVED_HOSTS: Readonly<Record<string, (host: RuntimeHost, history: OwnedHistory) => Promise<RuntimeHost>>> = {
  'detached clone': async (host) => {
    const clone = await host._queryController._graphCloner.openReadOnly();
    assert(clone instanceof RuntimeHost);
    return clone;
  },
  fork: async (host, history) => {
    const fork = await host.fork({ from: 'seed', at: history.seedSha, forkName: 'host-admission-fork' });
    assert(fork instanceof RuntimeHost);
    return fork;
  },
};

const STRAND = 'writes';

/** One patch that adds `bob` and attaches an owned reference to alice. */
function addBobAndAttach(patch: OwnedWrite): void {
  patch.addNode(BOB);
  patch.attachReference(node(ALICE), SLOT_NAME, owned('team/child'));
}

type OwnedWrite = Pick<PatchBuilder, 'addNode' | 'attachReference'>;
type HostWrite = (host: RuntimeHost) => Promise<object | string>;

/** Every way a host publishes, or stores for a later tick, a patch that a caller builds. */
export const HOST_WRITES: Readonly<Record<string, HostWrite>> = {
  'host.patch': async (host) => await host.patch(addBobAndAttach),
  'host.createPatch': async (host) => {
    const patch = await host.createPatch();
    addBobAndAttach(patch);
    return await patch.commit();
  },
  'host.writer': async (host) => {
    const session = await (await host.writer('bob-writer')).beginPatch();
    // A session has no attach method yet, so the attach goes to the builder that it holds.
    const builder: unknown = Reflect.get(session, '_builder');
    assert(builder instanceof PatchBuilder);
    addBobAndAttach(builder);
    return await session.commit();
  },
  'host.patchStrand': async (host) => await host.patchStrand(STRAND, addBobAndAttach),
  'host.queueStrandIntent': async (host) => await host.queueStrandIntent(STRAND, addBobAndAttach),
};

/** A graph with alice, a strand, and a clean cached state in the host that `referenceAdmission` opens. */
export async function writableHost(referenceAdmission?: ReferenceAdmissionPolicy): Promise<{ readonly host: RuntimeHost; readonly persistence: InMemoryGraphAdapter }> {
  const persistence = new InMemoryGraphAdapter();
  const host = await openHost(persistence, referenceAdmission);
  await host.patch((patch) => { patch.addNode(ALICE); });
  await host.createStrand({ strandId: STRAND });
  await host.materialize();
  return { host, persistence };
}

/**
 * Every published ref of the store with its target; a refused write leaves it
 * as it was. A writer reserves its dot counters when it begins, before it
 * knows the patch, so the allocation refs are not a publication.
 */
export async function storedRefs(persistence: InMemoryGraphAdapter): Promise<ReadonlyArray<readonly [string, string | null]>> {
  const refs = (await persistence.listRefs('refs/')).filter((ref) => !ref.includes('/allocation/'));
  return await Promise.all(refs.map(async (ref) => [ref, await persistence.readRef(ref)] as const));
}

/** Queues an intent without a reference and one with an owned attach, on nodes that do not overlap, so one tick takes both. */
export async function queueTwoIntents(host: RuntimeHost): Promise<void> {
  await host.queueStrandIntent(STRAND, (patch) => { patch.addNode('carol'); });
  await host.queueStrandIntent(STRAND, addBobAndAttach);
}

export async function tick(host: RuntimeHost): Promise<number> {
  await host.tickStrand(STRAND);
  return (await host._strandController._materializeStrandRead(STRAND)).state.references.facts().size;
}
