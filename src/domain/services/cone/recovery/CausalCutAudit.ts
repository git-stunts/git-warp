import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import CausalClosureWitness, {
  type CausalClosureStatus,
  type CausalGap,
  type CausalGapDimension,
} from './CausalClosureWitness.ts';

export type { CausalClosureStatus, CausalGap, CausalGapDimension };

/** Result of auditing whether a genesis-to-frontier set of patches is causally closed. */
export type CausalClosureAudit = Readonly<{
  readonly status: 'closed' | 'torn-causal-gap';
  readonly gaps: readonly CausalGap[];
  readonly witness: CausalClosureWitness;
}>;

/**
 * Audits whether every dot-counter requirement (from `patch.context` and
 * operation `observedDots`) and Lamport requirement (from `observedFrontier`)
 * across `entries` is satisfied by the minted dots and frontier positions.
 */
export function auditCausalClosure(
  entries: readonly PatchEntry[],
  frontier: ConeFrontier,
): CausalClosureAudit {
  const witness = CausalClosureWitness.fromGenesis(entries, frontier);
  return Object.freeze({
    status: witness.status === 'closed' ? 'closed' : 'torn-causal-gap',
    gaps: witness.gaps,
    witness,
  });
}
