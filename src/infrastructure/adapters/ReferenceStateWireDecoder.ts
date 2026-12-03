import z from 'zod';
import WarpError from '../../domain/errors/WarpError.ts';
import { LIVE_REFERENCE_KIND, OWNED_REFERENCE_KIND } from '../../domain/graph/reference/GraphReferenceWireBoundary.ts';
import type ReferenceState from '../../domain/graph/reference/ReferenceState.ts';
import ReferenceStateWireBoundary from '../../domain/graph/reference/ReferenceStateWireBoundary.ts';

const COMMON_REFERENCE = {
  graph: z.string(),
  handle: z.strictObject({ kind: z.string(), schema: z.number() }),
  capabilities: z.array(z.string()),
};
const REFERENCE = z.discriminatedUnion('kind', [
  z.strictObject({ ...COMMON_REFERENCE, kind: z.literal(OWNED_REFERENCE_KIND), pin: z.string() }),
  z.strictObject({ ...COMMON_REFERENCE, kind: z.literal(LIVE_REFERENCE_KIND), repository: z.string().nullable() }),
]);
const OWNER = z.array(z.string());
const REFERENCE_STATE = z.strictObject({
  owned: z.array(z.strictObject({
    graph: z.string(), owner: OWNER, slot: z.string(), attachment: z.string(), reference: REFERENCE, incarnation: z.array(z.string()),
  })),
  live: z.array(z.strictObject({
    owner: OWNER,
    slot: z.string(),
    reference: REFERENCE,
    eventId: z.strictObject({ lamport: z.number(), writerId: z.string(), patchSha: z.string(), opIndex: z.number() }),
  })),
});

/**
 * Decodes the `references` field of a full-v8 state (#819) into a domain
 * reference state. A field of the wrong shape, or with parts that the domain
 * constructors refuse, is refused with `E_INVALID_FULL_STATE_REFERENCES`.
 */
export default function decodeReferenceStateWire(value: unknown): ReferenceState {
  const parsed = REFERENCE_STATE.safeParse(value);
  if (!parsed.success) {
    throw invalidReferences();
  }
  try {
    return ReferenceStateWireBoundary.stateOf(parsed.data);
  } catch {
    throw invalidReferences();
  }
}

function invalidReferences(): WarpError {
  return new WarpError('Full state references field is not a valid reference state', 'E_INVALID_FULL_STATE_REFERENCES');
}
