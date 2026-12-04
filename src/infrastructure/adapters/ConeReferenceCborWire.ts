import z from 'zod';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import GraphReferenceWireBoundary from '../../domain/graph/reference/GraphReferenceWireBoundary.ts';
import ReferenceStateWireBoundary from '../../domain/graph/reference/ReferenceStateWireBoundary.ts';
import ConeReferenceRecord from '../../domain/services/cone/ConeReferenceRecord.ts';
import type GraphReferenceCodecPort from '../../ports/GraphReferenceCodecPort.ts';
import { REFERENCE_STATE_WIRE } from './ReferenceStateWireDecoder.ts';

const REFERENCE_KIND = 'reference';
const RECORD_KIND = z.object({ kind: z.literal(REFERENCE_KIND) });
const REFERENCE_RECORD_WIRE = z.strictObject({ kind: z.literal(REFERENCE_KIND), element: z.array(z.string()), ...REFERENCE_STATE_WIRE.shape });

/**
 * The CBOR wire form of a cone graph-reference record (#819): the element as
 * `[node]` or `[from, to, label]`, then the same `owned` and `live` fields as
 * a full-v8 checkpoint. Each reference is stored as its canonical
 * `git-warp/graph-reference` version 1 bytes, so the cone and the checkpoint
 * share one persisted reference encoding.
 */
export function encodeReferenceRecord(record: ConeReferenceRecord, references: GraphReferenceCodecPort): object {
  return {
    kind: REFERENCE_KIND,
    element: GraphReferenceWireBoundary.ownerWireOf(record.element),
    ...ReferenceStateWireBoundary.wireOf(record.state(), references),
  };
}

/** The reference record of `raw`; null when `raw` is not a reference record. A malformed reference record is corrupt. */
export function decodeReferenceRecord(raw: unknown, references: GraphReferenceCodecPort): ConeReferenceRecord | null {
  if (!RECORD_KIND.safeParse(raw).success) {
    return null;
  }
  const wire = parseRecord(raw);
  const element = GraphReferenceWireBoundary.ownerOf(wire.element);
  if (element === null) {
    throw corrupt();
  }
  try {
    const state = ReferenceStateWireBoundary.stateOf(wire, references);
    return new ConeReferenceRecord({ element, owned: state.ownedEntries(), live: state.liveRegisters() });
  } catch {
    throw corrupt();
  }
}

function parseRecord(raw: unknown): z.infer<typeof REFERENCE_RECORD_WIRE> {
  const parsed = REFERENCE_RECORD_WIRE.safeParse(raw);
  if (!parsed.success) {
    throw corrupt();
  }
  return parsed.data;
}

function corrupt(): ConeRecordError {
  return new ConeRecordError('Stored cone record is not a valid graph-reference record', { code: 'E_CONE_RECORD_CORRUPT' });
}
