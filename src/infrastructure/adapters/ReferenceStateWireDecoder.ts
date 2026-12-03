import z from 'zod';
import WarpError from '../../domain/errors/WarpError.ts';
import type GraphReferenceCodecPort from '../../ports/GraphReferenceCodecPort.ts';
import type ReferenceState from '../../domain/graph/reference/ReferenceState.ts';
import ReferenceStateWireBoundary from '../../domain/graph/reference/ReferenceStateWireBoundary.ts';

const OWNER = z.array(z.string());
/** The field shape of a stored reference state; the domain constructors validate its parts. */
export const REFERENCE_STATE_WIRE = z.strictObject({
  owned: z.array(z.strictObject({
    graph: z.string(), owner: OWNER, slot: z.string(), attachment: z.string(), reference: z.instanceof(Uint8Array), incarnation: z.array(z.string()),
  })),
  live: z.array(z.strictObject({
    owner: OWNER,
    slot: z.string(),
    reference: z.instanceof(Uint8Array),
    eventId: z.strictObject({ lamport: z.number(), writerId: z.string(), patchSha: z.string(), opIndex: z.number() }),
  })),
});

/**
 * Decodes the `references` field of a full-v8 state (#819) into a domain
 * reference state. A field of the wrong shape, or with parts that the domain
 * constructors refuse, is refused with `E_INVALID_FULL_STATE_REFERENCES`.
 */
export default function decodeReferenceStateWire(value: unknown, codec: GraphReferenceCodecPort): ReferenceState {
  const parsed = REFERENCE_STATE_WIRE.safeParse(value);
  if (!parsed.success) {
    throw invalidReferences();
  }
  try {
    return ReferenceStateWireBoundary.stateOf(parsed.data, codec);
  } catch {
    throw invalidReferences();
  }
}

function invalidReferences(): WarpError {
  return new WarpError('Full state references field is not a valid reference state', 'E_INVALID_FULL_STATE_REFERENCES');
}
