import type CodecPort from '../../ports/CodecPort.ts';
import BoundaryTransitionRecordCodecPort, {
  type BoundaryTransitionRecordDecodeResult,
} from '../../ports/BoundaryTransitionRecordCodecPort.ts';
import BoundaryTransitionRecord from '../../domain/services/provenance/BTR.ts';
import type BtrSigningEnvelope from '../../domain/services/provenance/BtrSigningEnvelope.ts';
import BtrSigningBytes from '../../domain/services/provenance/BtrSigningBytes.ts';
import MessageCodecError from '../../domain/errors/MessageCodecError.ts';
import VersionVector from '../../domain/crdt/VersionVector.ts';
import type { Dot } from '../../domain/crdt/Dot.ts';
import type { EventId } from '../../domain/utils/EventId.ts';
import defaultCborCodec from '../codecs/CborCodec.ts';
import type Patch from '../../domain/types/Patch.ts';
import type { PatchOp } from '../../domain/types/ops/unions.ts';
import type ReferenceAttach from '../../domain/types/ops/ReferenceAttach.ts';
import type { PatchEntry } from '../../domain/services/provenance/BoundaryTransitionProvenance.ts';
import type {
  BtrCanonicalPatch,
  BtrWireContext,
  BtrWireDot,
  BtrWireEntityAdmissionBoundary,
  BtrWireEntityAdmissionOrigin,
  BtrWireEvent,
  BtrWireOperation,
  BtrWireProvenanceEntry,
} from './BtrWireProvenanceEntry.ts';
import type { BtrWireRecord, BtrWireSigningEnvelope } from './BtrWireRecord.ts';
import { hydratePatchAtDecodeBoundary } from './PatchHydrationAdapter.ts';

const BTR_RECORD_LABEL = 'BoundaryTransitionRecord';

function decodeErrorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || value instanceof Uint8Array) {
    return false;
  }
  return true;
}

function readObject(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new MessageCodecError(`${label} must be an object`, {
      code: 'E_BTR_WIRE_INVALID_OBJECT',
    });
  }
  return value;
}

function readString(source: Record<string, unknown>, field: string, label: string): string {
  const value = source[field];
  if (typeof value !== 'string') {
    throw new MessageCodecError(`${label}.${field} must be a string`, {
      code: 'E_BTR_WIRE_INVALID_STRING',
    });
  }
  return value;
}

function readNumber(source: Record<string, unknown>, field: string, label: string): number {
  const value = source[field];
  if (typeof value !== 'number') {
    throw new MessageCodecError(`${label}.${field} must be a number`, {
      code: 'E_BTR_WIRE_INVALID_NUMBER',
    });
  }
  return value;
}

function readBytes(source: Record<string, unknown>, field: string, label: string): Uint8Array {
  const value = source[field];
  if (!(value instanceof Uint8Array)) {
    throw new MessageCodecError(`${label}.${field} must be bytes`, {
      code: 'E_BTR_WIRE_INVALID_BYTES',
    });
  }
  return new Uint8Array(value);
}

function readProvenanceEntry(value: unknown, label: string): PatchEntry {
  const source = readObject(value, label);
  return {
    patch: hydratePatchAtDecodeBoundary(source['patch']),
    sha: readString(source, 'sha', label),
  };
}

function readProvenanceEntries(source: Record<string, unknown>, label: string): PatchEntry[] {
  const value = source['P'];
  if (!Array.isArray(value)) {
    throw new MessageCodecError(`${label}.P must be an array`, {
      code: 'E_BTR_WIRE_INVALID_PROVENANCE',
    });
  }
  return value.map((entry, index) => readProvenanceEntry(entry, `${label}.P[${String(index)}]`));
}

type DecodedBtrWireRecord = {
  readonly version: number;
  readonly h_in: string;
  readonly h_out: string;
  readonly U_0: Uint8Array;
  readonly P: readonly PatchEntry[];
  readonly t: string;
  readonly kappa: string;
};

function decodeBtrWireRecord(value: unknown): DecodedBtrWireRecord {
  const source = readObject(value, BTR_RECORD_LABEL);
  return {
    version: readNumber(source, 'version', BTR_RECORD_LABEL),
    h_in: readString(source, 'h_in', BTR_RECORD_LABEL),
    h_out: readString(source, 'h_out', BTR_RECORD_LABEL),
    U_0: readBytes(source, 'U_0', BTR_RECORD_LABEL),
    P: readProvenanceEntries(source, BTR_RECORD_LABEL),
    t: readString(source, 't', BTR_RECORD_LABEL),
    kappa: readString(source, 'kappa', BTR_RECORD_LABEL),
  };
}

function toBtrCanonicalContext(context: Patch['context']): BtrWireContext {
  const entries = context instanceof VersionVector
    ? [...context.entries()]
    : Object.entries(context);
  const canonicalContext: { [writerId: string]: number } = {};
  for (const [writerId, counter] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    canonicalContext[writerId] = counter;
  }
  return canonicalContext;
}

function toBtrCanonicalDot(dot: Dot): BtrWireDot {
  return {
    writerId: dot.writerId,
    counter: dot.counter,
  };
}

/** The previous-version link of a property set or clear (#1334), which the record signs. A missing link adds no field and no bytes. */
function toBtrPreviousEvents(previous: readonly EventId[] | undefined): { readonly previous?: readonly BtrWireEvent[] } {
  return previous === undefined
    ? {}
    : { previous: previous.map(({ lamport, writerId, patchSha, opIndex }) => ({ lamport, writerId, patchSha, opIndex })) };
}

function toBtrCanonicalOperation(op: PatchOp): BtrWireOperation {
  switch (op.type) {
    case 'NodeAdd':
      return {
        type: op.type,
        node: op.node,
        dot: toBtrCanonicalDot(op.dot),
      };
    case 'NodeRemove':
      return {
        type: op.type,
        node: op.node,
        observedDots: [...op.observedDots].sort(),
      };
    case 'EdgeAdd':
      return {
        type: op.type,
        from: op.from,
        to: op.to,
        label: op.label,
        dot: toBtrCanonicalDot(op.dot),
      };
    case 'EdgeRemove':
      return {
        type: op.type,
        from: op.from,
        to: op.to,
        label: op.label,
        observedDots: [...op.observedDots].sort(),
      };
    case 'PropSet':
      return {
        type: op.type,
        node: op.node,
        key: op.key,
        value: op.value,
        ...toBtrPreviousEvents(op.previous),
      };
    case 'NodePropSet':
      return {
        type: op.type,
        node: op.node,
        key: op.key,
        value: op.value,
        ...toBtrPreviousEvents(op.previous),
      };
    case 'EdgePropSet':
      return {
        type: op.type,
        from: op.from,
        to: op.to,
        label: op.label,
        key: op.key,
        value: op.value,
        ...toBtrPreviousEvents(op.previous),
      };
    case 'PropertyClear':
      return {
        type: op.type,
        node: op.node,
        key: op.key,
        ...toBtrPreviousEvents(op.previous),
      };
    case 'BlobValue':
      return {
        type: op.type,
        node: op.node,
        oid: op.oid,
      };
    case 'ReferenceAttach':
      return toBtrReferenceAttach(op);
    default:
      return failUnsupportedBtrOperation(op);
  }
}

function failUnsupportedBtrOperation(_op: never): never {
  throw new MessageCodecError('Unsupported BTR operation type', {
    code: 'E_BTR_WIRE_UNSUPPORTED_OPERATION',
  });
}

/** A graph reference attach (#819) in the canonical BTR operation form. */
function toBtrReferenceAttach(op: ReferenceAttach): BtrWireOperation {
  return {
    type: op.type,
    graph: op.graph,
    owner: [...op.owner],
    slot: op.slot,
    reference: op.reference,
    observed: [...op.observed],
    dots: op.dots.map(toBtrCanonicalDot),
  };
}

function sortedStrings(values: readonly string[] | undefined): readonly string[] | undefined {
  return values === undefined ? undefined : [...values].sort();
}

function toBtrEntityAdmissionOrigin(
  origin: NonNullable<Patch['entityAdmissions']>[number]['origin'],
): BtrWireEntityAdmissionOrigin {
  if (origin.kind === 'allocated') {
    if (origin.namespace === null || origin.allocationDot === null) {
      throw new MessageCodecError('Allocated entity admission omitted its namespace', {
        code: 'E_BTR_WIRE_ENTITY_ADMISSION',
      });
    }
    return {
      kind: origin.kind,
      namespace: origin.namespace,
      allocationDot: toBtrCanonicalDot(origin.allocationDot),
    };
  }
  return { kind: origin.kind, namespace: null, allocationDot: null };
}

function toBtrEntityAdmissionBoundary(
  boundary: NonNullable<Patch['entityAdmissions']>[number],
): BtrWireEntityAdmissionBoundary {
  return {
    operationIndex: boundary.operationIndex,
    operationCount: boundary.operationCount,
    origin: toBtrEntityAdmissionOrigin(boundary.origin),
  };
}

function toBtrCanonicalPatch(patch: Patch): BtrCanonicalPatch {
  const reads = sortedStrings(patch.reads);
  const writes = sortedStrings(patch.writes);
  const entityAdmissions = patch.entityAdmissions?.map(toBtrEntityAdmissionBoundary);
  return {
    schema: patch.schema,
    writer: patch.writer,
    lamport: patch.lamport,
    context: toBtrCanonicalContext(patch.context),
    ops: patch.ops.map(toBtrCanonicalOperation),
    ...(reads === undefined ? {} : { reads }),
    ...(writes === undefined ? {} : { writes }),
    ...(entityAdmissions === undefined ? {} : { entityAdmissions }),
  };
}

function toBtrWireProvenanceEntry(entry: PatchEntry): BtrWireProvenanceEntry {
  return {
    patch: toBtrCanonicalPatch(entry.patch),
    sha: entry.sha,
  };
}

function toBtrWireSigningEnvelope(envelope: BtrSigningEnvelope): BtrWireSigningEnvelope {
  return {
    version: envelope.version,
    h_in: envelope.h_in,
    h_out: envelope.h_out,
    U_0: envelope.U_0,
    P: envelope.P.map(toBtrWireProvenanceEntry),
    t: envelope.t,
  };
}

function toBtrWireRecord(record: BoundaryTransitionRecord): BtrWireRecord {
  return {
    ...toBtrWireSigningEnvelope(record.envelope),
    kappa: record.kappa,
  };
}

export default class BtrCodecAdapter extends BoundaryTransitionRecordCodecPort {
  readonly #codec: CodecPort;

  constructor(codec: CodecPort = defaultCborCodec) {
    super();
    this.#codec = codec;
  }

  override signingBytes(envelope: BtrSigningEnvelope): BtrSigningBytes {
    const bytes = this.#codec.encode<BtrWireSigningEnvelope>(toBtrWireSigningEnvelope(envelope));
    return BtrSigningBytes.fromCanonicalBtrSigningEncoder(bytes);
  }

  override encodeRecord(record: BoundaryTransitionRecord): Uint8Array {
    return this.#codec.encode<BtrWireRecord>(toBtrWireRecord(record));
  }

  override decodeRecord(bytes: Uint8Array): BoundaryTransitionRecordDecodeResult {
    try {
      const wire = decodeBtrWireRecord(this.#codec.decode(bytes));
      return {
        kind: 'decoded_boundary_transition_record',
        record: new BoundaryTransitionRecord({
          version: wire.version,
          h_in: wire.h_in,
          h_out: wire.h_out,
          U_0: wire.U_0,
          P: wire.P,
          t: wire.t,
          kappa: wire.kappa,
        }),
      };
    } catch (error) {
      return {
        kind: 'boundary_transition_record_decode_failed',
        reason: decodeErrorReason(error),
      };
    }
  }
}

export { BtrCodecAdapter };
