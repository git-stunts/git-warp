import z from 'zod';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeBasisWitness, {
  type PersistedDotRequirement,
  type PersistedLamportRequirement,
} from '../../domain/services/cone/ConeBasisWitness.ts';
import type {
  UnresolvedDotClaim,
} from '../../domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import type CodecPort from '../../ports/CodecPort.ts';

const WITNESS_KIND = 'cone-basis-witness';
const WITNESS_VERSION = 1;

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

  constructor(codec: CodecPort) {
    this.#codec = codec;
    Object.freeze(this);
  }

  encode(witness: ConeBasisWitness): Uint8Array {
    if (!(witness instanceof ConeBasisWitness)) {
      throw new ConeRecordError('ConeWitnessCborCodec requires a ConeBasisWitness', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    return this.#codec.encode({
      kind: WITNESS_KIND,
      version: WITNESS_VERSION,
      witnessedClockCounters: [...witness.witnessedClockCounters.entries()],
      mintedMaxDots: [...witness.mintedMaxDots.entries()],
      unresolvedDotClaims: witness.unresolvedDotClaims.map(encodeClaim),
      unsatisfiedDotRequirements: witness.unsatisfiedDotRequirements.map(encodeDotRequirement),
      unsatisfiedLamportRequirements: witness.unsatisfiedLamportRequirements.map(encodeLamportRequirement),
    });
  }

  decode(bytes: Uint8Array): ConeBasisWitness {
    const raw = decodeRawCbor(this.#codec, bytes);
    const parsed = WITNESS_WIRE.safeParse(raw);
    if (!parsed.success) {
      throw new ConeRecordError('Stored cone basis witness does not match wire schema', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    return new ConeBasisWitness({
      witnessedClockCounters: toUniqueCounterMap(parsed.data.witnessedClockCounters, 'witnessedClockCounters'),
      mintedMaxDots: toUniqueCounterMap(parsed.data.mintedMaxDots, 'mintedMaxDots'),
      unresolvedDotClaims: parsed.data.unresolvedDotClaims.map(decodeClaim),
      unsatisfiedDotRequirements: parsed.data.unsatisfiedDotRequirements.map(decodeDotRequirement),
      unsatisfiedLamportRequirements: parsed.data.unsatisfiedLamportRequirements.map(decodeLamportRequirement),
    });
  }
}

function decodeRawCbor(codec: CodecPort, bytes: Uint8Array): unknown {
  try {
    return codec.decode<unknown>(bytes);
  } catch {
    throw new ConeRecordError('Stored cone basis witness does not decode', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function toUniqueCounterMap(pairs: ReadonlyArray<readonly [string, number]>, field: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const [writer, counter] of pairs) {
    if (map.has(writer)) {
      throw new ConeRecordError(`Stored cone basis witness has duplicate writer in ${field}`, {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { field, writer },
      });
    }
    map.set(writer, counter);
  }
  return map;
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
