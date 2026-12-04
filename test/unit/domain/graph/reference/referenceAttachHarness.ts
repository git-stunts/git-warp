import DotMint from '../../../../../src/domain/crdt/DotMint.ts';
import type EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import OwnedSlotOccupant from '../../../../../src/domain/graph/reference/OwnedSlotOccupant.ts';
import LiveSlotOccupant from '../../../../../src/domain/graph/reference/LiveSlotOccupant.ts';
import ReferenceSlotPlurality from '../../../../../src/domain/graph/reference/ReferenceSlotPlurality.ts';
import type { ReferenceOwner } from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import type { PatchBuilder } from '../../../../../src/domain/services/PatchBuilder.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import type Patch from '../../../../../src/domain/types/Patch.ts';
import { createPatchBuilder } from '../../services/PatchBuilderTestHarness.ts';

export const SLOT_NAME = 'child';
export const SLOT = new AttachmentKey(SLOT_NAME);
export const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
/** The admission policy that #821 opens; tests inject it to admit owned attaches (#819, F-8). */
export const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OPEN_GATE);

/** One committed patch with a stable fake sha. */
export type Written = { readonly patch: Patch; readonly sha: string };

let shaCounter = 0;

/** A builder for `writerId` that observes `state`, with the activation gate open unless `gate` says otherwise. */
export function writer(writerId: string, state: WarpState, gate: OwnedReferenceActivation = OPEN_GATE): PatchBuilder {
  const counter = state.observedFrontier.get(writerId) ?? 0;
  return createPatchBuilder({
    writerId,
    lamport: 1 + Math.max(0, ...[...state.observedFrontier.entries()].map(([, value]) => value)),
    versionVector: state.observedFrontier.clone(),
    dotMint: DotMint.after(writerId, counter),
    getCurrentState: () => state,
    referenceActivation: gate,
  });
}

/** Builds the patch of `builder` with a fresh fake sha. */
export function written(builder: PatchBuilder): Written {
  shaCounter += 1;
  return { patch: builder.build(), sha: shaCounter.toString(16).padStart(40, '0') };
}

/** `base` after applying `patches` in order, with owned admission open. */
export function apply(base: WarpState, ...patches: Written[]): WarpState {
  return reducePatches(patches, base, { admission: OPEN_ADMISSION });
}

export function node(id: string): NodeRecord {
  return NodeRecord.fromLegacyNodeId(id);
}

/** A comparable summary of everything a reader sees at one causal cut. */
export function summary(state: WarpState, owners: readonly ReferenceOwner[] = []): string[] {
  const nodes = state.nodeRecords().map((record) => `node ${record.id.toString()}`);
  const edges = state.edgeRecords().map((record) => `edge ${record.id.toString()}`);
  const facts = state.references.facts().facts().map((fact) => `fact ${fact.attachment.toString()} ${fact.commitment.toString()}`);
  const slots = owners.map((owner) => `slot ${describeSlot(state, owner)}`);
  return [...nodes, ...edges, ...facts, ...slots];
}

function describeSlot(state: WarpState, owner: ReferenceOwner): string {
  const reading = state.references.slot(owner, SLOT);
  if (reading instanceof ReferenceSlotPlurality) {
    return `plurality ${reading.targets().map((target) => target.graph.toString()).join(',')} shadow ${String(reading.shadowedLive?.graph.toString())}`;
  }
  if (reading instanceof OwnedSlotOccupant) {
    return `owned ${reading.reference.graph.toString()} x${String(reading.facts.length)} shadow ${String(reading.shadowedLive?.graph.toString())}`;
  }
  if (reading instanceof LiveSlotOccupant) {
    return `live ${reading.reference.graph.toString()}`;
  }
  return 'empty';
}

/** A state where `nodes` exist and `edges` connect them, written by `seed`. */
export function seeded(nodes: readonly string[], edges: readonly EdgeRecord[] = []): WarpState {
  const builder = writer('seed', WarpState.empty());
  for (const id of nodes) {
    builder.addNode(id);
  }
  for (const edge of edges) {
    builder.addEdge(edge.from.toString(), edge.to.toString(), edge.typeId.toString());
  }
  return apply(WarpState.empty(), written(builder));
}
