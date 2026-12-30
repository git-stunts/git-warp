import type PatchEntry from '../../artifacts/PatchEntry.ts';
import EdgeAdd from '../../types/ops/EdgeAdd.ts';
import EdgePropSet from '../../types/ops/EdgePropSet.ts';
import EdgeRemove from '../../types/ops/EdgeRemove.ts';
import NodeAdd from '../../types/ops/NodeAdd.ts';
import NodePropSet from '../../types/ops/NodePropSet.ts';
import NodeRemove from '../../types/ops/NodeRemove.ts';
import PropSet from '../../types/ops/PropSet.ts';
import PropertyClear from '../../types/ops/PropertyClear.ts';
import ReferenceAttach from '../../types/ops/ReferenceAttach.ts';
import OwnedReferenceAttachment from '../../graph/reference/OwnedReferenceAttachment.ts';
import type { PatchOp } from '../../types/ops/unions.ts';
import { EventId } from '../../utils/EventId.ts';
import { decodeLegacyEdgePropNode, encodeEdgeKey, isLegacyEdgePropNode } from '../KeyCodec.ts';
import type ConeConcurrency from './ConeConcurrency.ts';
import type ConeElementEffect from './ConeElementEffect.ts';
import ConeElementEffects from './ConeElementEffects.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import ConeNodeRecord from './ConeNodeRecord.ts';
import type ConeConcurrentValue from './ConeConcurrentValue.ts';
import ConeObservation from './ConeObservation.ts';
import ConeRegisterTurn from './ConeRegisterTurn.ts';

/**
 * Folds one patch into the concurrency its records retain (#1039).
 *
 * Per element the patch contributes its last write to each register and its
 * last lifecycle effect (a remove that observed dots, or an add or property
 * edit), each at the event the reducer gives that operation, so the LWW
 * winner the reducer keeps is always one of the register's members. A
 * remove that observed no dot removes nothing and is not an effect.
 */
export default class ConeConcurrencyFold {
  readonly #observation: ConeObservation;
  readonly #nodes: ConeElementEffects;
  readonly #edges: ConeElementEffects;

  private constructor(entry: PatchEntry, implicit: ReadonlyMap<string, number>) {
    this.#observation = ConeObservation.ofPatch(entry, implicit);
    this.#nodes = new ConeElementEffects(this.#observation);
    this.#edges = new ConeElementEffects(this.#observation);
    entry.patch.ops.forEach((op, index) => {
      const event = new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, index);
      if (!this.#collectReassertion(op, event) && !this.#collectNode(op, event)) {
        this.#collectEdge(op, event);
      }
    });
  }

  /** The effects of `entry`, whose patch also observed `implicit` when it is a strand patch. */
  static of(entry: PatchEntry, implicit: ReadonlyMap<string, number>): ConeConcurrencyFold {
    return new ConeConcurrencyFold(entry, implicit);
  }

  /** `record`, which holds the patch's writes, with its concurrency; `before` is the record without the patch. */
  node(record: ConeNodeRecord, before: ConeNodeRecord): ConeNodeRecord {
    const effect = this.#nodes.of(record.nodeId);
    return effect === null ? record : record.withConcurrency(this.#folded(effect, record, before));
  }

  /** The edge form of {@link ConeConcurrencyFold.node}. */
  edge(record: ConeEdgeRecord, before: ConeEdgeRecord): ConeEdgeRecord {
    const effect = this.#edges.of(record.edgeKey);
    return effect === null ? record : record.withConcurrency(this.#folded(effect, record, before));
  }

  /** The record's concurrency after the patch, with the overruled clears of each register that it wrote. */
  #folded(effect: ConeElementEffect, after: ConeNodeRecord | ConeEdgeRecord, before: ConeNodeRecord | ConeEdgeRecord): ConeConcurrency {
    const turn = new ConeRegisterTurn({ before, after, observation: this.#observation });
    return effect.appliedTo(effect.settledClears(after.concurrency, turn), this.#observation);
  }

  /** The source patch's last admitted value for this exact owner and property key. */
  value(record: ConeNodeRecord | ConeEdgeRecord, key: string): ConeConcurrentValue | null {
    const effect = record instanceof ConeNodeRecord ? this.#nodes.of(record.nodeId) : this.#edges.of(record.edgeKey);
    return effect?.value(key) ?? null;
  }

  /** An owned attach reasserts its owner closure: each element it re-adds gets an add-like lifecycle edit (#819). */
  #collectReassertion(op: PatchOp, event: EventId): boolean {
    if (!(op instanceof ReferenceAttach)) {
      return false;
    }
    const { payload } = op;
    if (payload instanceof OwnedReferenceAttachment) {
      for (const [node] of payload.nodes) {
        this.#nodes.lifecycle(node, { event, role: 'edit' });
      }
      if (payload.edge !== null) {
        this.#edges.lifecycle(payload.edge.key, { event, role: 'edit' });
      }
    }
    return true;
  }

  #collectNode(op: PatchOp, event: EventId): boolean {
    if (op instanceof NodeAdd) {
      this.#nodes.lifecycle(op.node, { event, role: 'edit' });
    } else if (op instanceof NodeRemove) {
      this.#nodes.remove(op.node, { event, observedDots: op.observedDots });
    } else if (isNodeProperty(op)) {
      this.#nodes.write(op.node, { op, event });
    } else if (op instanceof PropertyClear) {
      this.#nodes.clear(op.node, { key: op.key, event });
    } else {
      return false;
    }
    return true;
  }

  #collectEdge(op: PatchOp, event: EventId): void {
    if (op instanceof EdgeAdd) {
      this.#edges.lifecycle(encodeEdgeKey(op.from, op.to, op.label), { event, role: 'edit' });
    } else if (op instanceof EdgeRemove) {
      this.#edges.remove(encodeEdgeKey(op.from, op.to, op.label), { event, observedDots: op.observedDots });
    } else if (op instanceof EdgePropSet) {
      this.#edges.write(encodeEdgeKey(op.from, op.to, op.label), { op, event });
    } else if (op instanceof PropSet) {
      const { from, to, label } = decodeLegacyEdgePropNode(op.node);
      this.#edges.write(encodeEdgeKey(from, to, label), { op, event });
    }
  }
}

/** A node property write: canonical, or a legacy `PropSet` whose node is not an edge-property node. */
function isNodeProperty(op: PatchOp): op is NodePropSet | PropSet {
  return op instanceof NodePropSet || (op instanceof PropSet && !isLegacyEdgePropNode(op.node));
}
