import z from 'zod';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeBasisWitness, {
  comparePersistedDotRequirements,
  comparePersistedLamportRequirements,
  compareUnresolvedDotClaims,
  type PersistedDotRequirement,
  type PersistedLamportRequirement,
} from '../../domain/services/cone/ConeBasisWitness.ts';
import type { UnresolvedDotClaim } from '../../domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type { CodecDecodeBound } from '../../ports/CodecPort.ts';
import { DEFAULT_DECODE_BOUND, requireBoundedCbor } from '../codecs/CborCodec.ts';

const WITNESS_KIND = 'cone-basis-witness';
const WITNESS_VERSION = 1;
const E_CONE_RECORD_OVER_BOUND = 'E_CONE_RECORD_OVER_BOUND';
const STRUCTURE_BOUND_REASONS: ReadonlySet<string> = new Set([
  'nesting depth exceeds the configured maximum',
  'decoded item count exceeds the configured maximum',
  'container entry count exceeds the configured maximum',
]);

const NON_EMPTY_STRING = z.string().min(1);
const POSITIVE_INT = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const DOT_SET_WIRE = z.enum(['node', 'edge']);
const COUNTER_PAIR_WIRE = z.tuple([NON_EMPTY_STRING, POSITIVE_INT]);

const TARGET_WIRE = z.union([
  z.object({ kind: z.literal('set'), set: DOT_SET_WIRE }).strict(),
  z.object({ kind: z.literal('owner-closure'), sets: z.array(DOT_SET_WIRE).min(1) }).strict(),
]);

const CLAIM_WIRE = z.tuple([
  NON_EMPTY_STRING,
  NON_EMPTY_STRING,
  NON_EMPTY_STRING,
  POSITIVE_INT,
  TARGET_WIRE,
  z.enum(['absent-in-cut', 'wrong-or-set']),
  DOT_SET_WIRE.nullable(),
]);

const DOT_REQ_WIRE = z.tuple([
  NON_EMPTY_STRING,
  POSITIVE_INT,
  z.enum(['dot', 'legacy-watermark']),
  NON_EMPTY_STRING,
  NON_EMPTY_STRING,
]);

const LAMPORT_REQ_WIRE = z.tuple([
  NON_EMPTY_STRING,
  POSITIVE_INT,
  NON_EMPTY_STRING,
  NON_EMPTY_STRING,
]);

const WITNESS_WIRE = z.object({
  kind: z.literal(WITNESS_KIND),
  version: z.literal(WITNESS_VERSION),
  witnessedClockCounters: z.array(COUNTER_PAIR_WIRE),
  mintedMaxDots: z.array(COUNTER_PAIR_WIRE),
  unresolvedDotClaims: z.array(CLAIM_WIRE),
  unsatisfiedDotRequirements: z.array(DOT_REQ_WIRE),
  unsatisfiedLamportRequirements: z.array(LAMPORT_REQ_WIRE),
}).strict();

type TargetWire = z.infer<typeof TARGET_WIRE>;
type ClaimWire = z.infer<typeof CLAIM_WIRE>;
type DotReqWire = z.infer<typeof DOT_REQ_WIRE>;
type LamportReqWire = z.infer<typeof LAMPORT_REQ_WIRE>;

/** Canonical CBOR codec for persisted whole-basis witness metadata (#1501). */
export default class ConeWitnessCborCodec {
  readonly #codec: CodecPort;
  readonly #bound: CodecDecodeBound;

  constructor(codec: CodecPort, bound: CodecDecodeBound = DEFAULT_DECODE_BOUND) {
    this.#codec = codec;
    this.#bound = bound;
    Object.freeze(this);
  }

  encode(witness: ConeBasisWitness): Uint8Array {
    if (!(witness instanceof ConeBasisWitness)) {
      throw new ConeRecordError('ConeWitnessCborCodec requires a ConeBasisWitness', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    const bytes = this.#codec.encode({
      kind: WITNESS_KIND,
      version: WITNESS_VERSION,
      witnessedClockCounters: [...witness.witnessedClockCounters.entries()],
      mintedMaxDots: [...witness.mintedMaxDots.entries()],
      unresolvedDotClaims: witness.unresolvedDotClaims.map(encodeClaim),
      unsatisfiedDotRequirements: witness.unsatisfiedDotRequirements.map(encodeDotRequirement),
      unsatisfiedLamportRequirements: witness.unsatisfiedLamportRequirements.map(encodeLamportRequirement),
    });
    requireBoundedCbor(bytes, (reason) => overBoundError(bytes.byteLength, reason), this.#bound);
    return bytes;
  }

  decode(bytes: Uint8Array): ConeBasisWitness {
    if (bytes.byteLength > this.#bound.maxBytes) {
      throw overBoundError(
        bytes.byteLength,
        `encoded byte length ${String(bytes.byteLength)} exceeds ${String(this.#bound.maxBytes)}`,
      );
    }
    requireBoundedCbor(bytes, (reason) => decodeBoundError(bytes.byteLength, reason), this.#bound);
    const raw = decodeRawCbor(this.#codec, bytes, this.#bound);
    const parsed = WITNESS_WIRE.safeParse(raw);
    if (!parsed.success) {
      throw new ConeRecordError('Stored cone basis witness does not match wire schema', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    const unresolvedDotClaims = parsed.data.unresolvedDotClaims.map(decodeClaim);
    const unsatisfiedDotRequirements = parsed.data.unsatisfiedDotRequirements.map(decodeDotRequirement);
    const unsatisfiedLamportRequirements = parsed.data.unsatisfiedLamportRequirements.map(decodeLamportRequirement);
    requireStrictOrder(unresolvedDotClaims, compareUnresolvedDotClaims, 'unresolvedDotClaims');
    requireStrictOrder(unsatisfiedDotRequirements, comparePersistedDotRequirements, 'unsatisfiedDotRequirements');
    requireStrictOrder(unsatisfiedLamportRequirements, comparePersistedLamportRequirements, 'unsatisfiedLamportRequirements');
    return new ConeBasisWitness({
      witnessedClockCounters: toCanonicalCounterMap(parsed.data.witnessedClockCounters, 'witnessedClockCounters'),
      mintedMaxDots: toCanonicalCounterMap(parsed.data.mintedMaxDots, 'mintedMaxDots'),
      unresolvedDotClaims,
      unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements,
    });
  }
}

function overBoundError(encodedBytes: number, reason: string): ConeRecordError {
  return new ConeRecordError(`Cone basis witness exceeds decode bound: ${reason}`, {
    code: E_CONE_RECORD_OVER_BOUND,
    context: { encodedBytes, reason },
  });
}

function decodeBoundError(encodedBytes: number, reason: string): ConeRecordError {
  if (STRUCTURE_BOUND_REASONS.has(reason)) {
    return overBoundError(encodedBytes, reason);
  }
  return new ConeRecordError(`Stored cone basis witness does not decode: ${reason}`, {
    code: 'E_CONE_RECORD_CORRUPT',
    context: { encodedBytes, reason },
  });
}

function decodeRawCbor(codec: CodecPort, bytes: Uint8Array, bound: CodecDecodeBound): unknown {
  try {
    return codec.decodeWithin<unknown>(bytes, bound);
  } catch {
    throw new ConeRecordError('Stored cone basis witness does not decode', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function toCanonicalCounterMap(pairs: ReadonlyArray<readonly [string, number]>, field: string): Map<string, number> {
  const map = new Map<string, number>();
  let previous: string | null = null;
  for (const [writer, counter] of pairs) {
    if (previous !== null && compareStrings(previous, writer) >= 0) {
      throw new ConeRecordError(`Stored cone basis witness has non-canonical writer order in ${field}`, {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { field, writer },
      });
    }
    previous = writer;
    map.set(writer, counter);
  }
  return map;
}

function requireStrictOrder<T>(items: readonly T[], compare: (left: T, right: T) => number, field: string): void {
  let previous: T | undefined;
  let index = 0;
  for (const current of items) {
    if (previous !== undefined && compare(previous, current) >= 0) {
      throw new ConeRecordError(`Stored cone basis witness has non-canonical order in ${field}`, {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { field, index },
      });
    }
    previous = current;
    index += 1;
  }
}

function encodeClaim(claim: UnresolvedDotClaim): ClaimWire {
  const target: TargetWire = claim.target.kind === 'set'
    ? { kind: 'set', set: claim.target.set }
    : { kind: 'owner-closure', sets: [...claim.target.sets] };
  return [
    claim.patchSha,
    claim.patchWriter,
    claim.writer,
    claim.counter,
    target,
    claim.intrinsicFinding,
    claim.witnessedInSet,
  ];
}

function decodeClaim(wire: ClaimWire): UnresolvedDotClaim {
  const [patchSha, patchWriter, writer, counter, target, intrinsicFinding, witnessedInSet] = wire;
  if (target.kind === 'owner-closure') {
    requireStrictOrder(target.sets, compareStrings, 'unresolvedDotClaims.target.sets');
  }
  return { patchSha, patchWriter, writer, counter, target, intrinsicFinding, witnessedInSet };
}

function encodeDotRequirement(req: PersistedDotRequirement): DotReqWire {
  return [req.writer, req.required, req.clockKind, req.patchSha, req.patchWriter];
}

function decodeDotRequirement(wire: DotReqWire): PersistedDotRequirement {
  const [writer, required, clockKind, patchSha, patchWriter] = wire;
  return { writer, required, clockKind, patchSha, patchWriter };
}

function encodeLamportRequirement(req: PersistedLamportRequirement): LamportReqWire {
  return [req.writer, req.required, req.patchSha, req.patchWriter];
}

function decodeLamportRequirement(wire: LamportReqWire): PersistedLamportRequirement {
  const [writer, required, patchSha, patchWriter] = wire;
  return { writer, required, patchSha, patchWriter };
}
