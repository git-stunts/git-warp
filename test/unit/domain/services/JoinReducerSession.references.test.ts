/**
 * #1283 / #819 (Baker Street F-1): session replay applies `ReferenceAttach`.
 *
 * Oracle: the in-memory reducer (`reducePatches`) over the same history.
 * It is the canonical fold. Session replay must give the same membership,
 * the same graph references (facts with their incarnations, and live
 * registers), the same receipts and the same diff, for the M7 matrix
 * histories in every order.
 */

import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import EdgeRecord from '../../../../src/domain/graph/EdgeRecord.ts';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import StateSession from '../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../src/domain/orset/trie/TrieGeometry.ts';
import { reduceSessionBackedState, type MaterializeSessionOpen } from '../../../../src/domain/services/controllers/MaterializeSessionBridge.ts';
import { applyLivenessInSession } from '../../../../src/domain/services/JoinReducerSession.ts';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import type { TickReceipt } from '../../../../src/domain/types/TickReceipt.ts';
import type MaterializationWorkspacePort from '../../../../src/ports/MaterializationWorkspacePort.ts';
import cborCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryMaterializationStore from '../../../helpers/InMemoryMaterializationStore.ts';
import { InMemoryTrieStore } from '../../../helpers/trieHelpers.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, summary, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const GEOMETRY = TrieGeometry.default16way();
const ALICE = node('user:alice');
const BOB = node('user:bob');
const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });

type History = { readonly name: string; readonly seed: Written; readonly concurrent: readonly Written[] };

function seedOf(nodes: readonly string[], edges: readonly EdgeRecord[] = []): Written {
  const builder = writer('seed', WarpState.empty());
  for (const id of nodes) { builder.addNode(id); }
  for (const edge of edges) { builder.addEdge(edge.from.toString(), edge.to.toString(), edge.typeId.toString()); }
  return written(builder);
}

function histories(): History[] {
  const people = seedOf(['user:alice', 'user:bob'], [EDGE]);
  const base = apply(WarpState.empty(), people);
  const removed = apply(base, written(writer('carol', base).removeNode('user:alice')));
  const removal = written(writer('carol', base).removeNode('user:alice'));
  return [
    { name: 'owned attach x concurrent owner removal', seed: people, concurrent: [removal, written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')))] },
    { name: 'owned edge attach x concurrent endpoint removal', seed: people, concurrent: [written(writer('dave', base).removeNode('user:bob')), written(writer('bob', base).attachReference(EDGE, SLOT_NAME, owned('team/x')))] },
    { name: 'owned x owned in one slot', seed: people, concurrent: [written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x'))), written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/y')))] },
    { name: 'owned x live in one slot', seed: people, concurrent: [written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x'))), written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/y')))] },
    { name: 'live x live in one slot', seed: people, concurrent: [written(writer('bob', base).attachReference(BOB, SLOT_NAME, live('team/x'))), written(writer('carol', base).attachReference(BOB, SLOT_NAME, live('team/y')))] },
    { name: 'reused identifier after removal', seed: people, concurrent: [removal, written(writer('dave', removed).addNode('user:alice')), written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')))] },
    { name: 'three writers', seed: people, concurrent: [written(writer('w1', base).attachReference(ALICE, SLOT_NAME, owned('team/x'))), written(writer('w2', base).removeNode('user:alice')), written(writer('w3', base).attachReference(ALICE, SLOT_NAME, live('team/y')))] },
  ];
}

/** Every causal order: the seed first, then each order of the concurrent patches, then a duplicate replay of the last. */
function orders(history: History): Written[][] {
  const permute = (items: readonly Written[]): Written[][] => items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) => permute([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
  return permute(history.concurrent).map((order) => [history.seed, ...order, order[order.length - 1]!]);
}

async function inSession(order: readonly Written[], mode: { receipts: boolean; wantDiff: boolean }) {
  const store = new InMemoryTrieStore();
  return await reduceSessionBackedState({
    openStateSession: async (roots: MaterializeSessionOpen, options: { readonly workspace: MaterializationWorkspacePort }) =>
      await StateSession.open({ ...roots, store, codec: cborCodec, geometry: GEOMETRY, workspace: options.workspace }),
    materializations: new InMemoryMaterializationStore(),
    coordinate: new MaterializationCoordinate({ frontier: new Map([['seed', 'f'.repeat(40)]]), ceiling: null }),
    patches: order.map((entry) => new PatchEntry(entry)),
    ...mode,
    admission: OPEN_ADMISSION,
  });
}

/** The canonical fold, with owned admission open as #821 will open it. */
function canonical(order: readonly Written[]): WarpState {
  return reducePatches(order, undefined, { admission: OPEN_ADMISSION });
}

/** Membership, slot reads, facts with incarnations and live registers with their events. */
function fold(state: WarpState): string[] {
  const incarnations = state.references.ownedEntries().map((entry) => `incarnation ${entry.fact.attachment.toString()} ${[...entry.incarnation].sort().join(',')}`);
  const registers = state.references.liveRegisters().map((register) => `live ${register.owner.id.toString()} ${register.slot.toString()} ${register.reference.graph.toString()} ${register.eventId.lamport}/${register.eventId.writerId}/${register.eventId.patchSha}/${register.eventId.opIndex}`);
  const dots = [...state.nodeAlive.getDots('user:alice'), ...state.nodeAlive.getDots('user:bob')].sort().join(',');
  return [...summary(state, [ALICE, BOB, EDGE]), ...incarnations, ...registers, `dots ${dots}`];
}

function outcomes(receipts: readonly TickReceipt[]): string[] {
  return receipts.flatMap((receipt) => receipt.ops.map((op) => `${op.op}:${op.target}:${op.result}`));
}

describe('session replay applies ReferenceAttach like the canonical fold (#1283)', () => {
  for (const history of histories()) {
    it(`gives the same state as reducePatches: ${history.name}`, async () => {
      for (const order of orders(history)) {
        const reduced = await inSession(order, { receipts: false, wantDiff: false });
        expect(fold(reduced.state)).toEqual(fold(canonical(order)));
      }
    });

    it(`gives the same receipts and diff as reducePatches: ${history.name}`, async () => {
      for (const order of orders(history)) {
        const memoryReceipts = reducePatches(order, undefined, { receipts: true, admission: OPEN_ADMISSION });
        const sessionReceipts = await inSession(order, { receipts: true, wantDiff: false });
        expect(outcomes(sessionReceipts.receipts ?? [])).toEqual(outcomes(memoryReceipts.receipts));
        const memoryDiff = reducePatches(order, undefined, { trackDiff: true, admission: OPEN_ADMISSION }).diff;
        const sessionDiff = (await inSession(order, { receipts: false, wantDiff: true })).diff;
        expect({ nodesAdded: sessionDiff?.nodesAdded, edgesAdded: sessionDiff?.edgesAdded, nodesRemoved: sessionDiff?.nodesRemoved })
          .toEqual({ nodesAdded: memoryDiff.nodesAdded, edgesAdded: memoryDiff.edgesAdded, nodesRemoved: memoryDiff.nodesRemoved });
      }
    });
  }

  it('the liveness-only cold read applies the reassertion dots of an owned attach', async () => {
    const [history] = histories();
    const order = [history!.seed, ...history!.concurrent];
    const session = await StateSession.open({ nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(), codec: cborCodec, geometry: GEOMETRY });
    for (const { patch, sha } of order) {
      await applyLivenessInSession(session, patch, { sha, admission: OPEN_ADMISSION });
    }
    expect(await session.nodeContains('user:alice')).toBe(canonical(order).nodeAlive.contains('user:alice'));
    expect(await session.nodeContains('user:alice')).toBe(true);
  });
});
