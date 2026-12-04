import type { RepairHint } from '../../api/ReceiptSupport.ts';

const CAPACITY_REPAIR = Object.freeze([Object.freeze({
  code: 'retention_capacity_exhausted',
  message: 'This graph has used every retention slot it was opened with, and the limit cannot be raised yet.',
})]);
/**
 * A frontier whose stored bytes pass `frontierBytes` names more writers than one basis can
 * record, about 36,800 to 72,300 with SHA-1 object IDs and about 30,400 to 51,100 with
 * SHA-256, so custody retains no write over it (#1197).
 */
const FRONTIER_LIMIT_REPAIR = Object.freeze([Object.freeze({
  code: 'frontier_limit_reached',
  message: 'This clone holds more writer chains than one basis frontier can record (4 MiB: about 36,800 to 72,300 with SHA-1 object IDs, about 30,400 to 51,100 with SHA-256), so it accepts no write. No git-warp command reduces the frontier; docs/topics/getting-started.md states the bound and how to stay below it.',
})]);
/** A write whose finalized record could pass the journal's 5 MiB per-record limit is refused before it publishes (#1074 review F-3). */
const OUTCOME_TOO_LARGE_REPAIR = Object.freeze([Object.freeze({
  code: 'write_outcome_too_large',
  message: 'This write is too large for the write journal to keep its outcome (5 MiB per record). Split its intents into smaller writes.',
})]);
/** What repairs a refusal, by cause. */
const REPAIRS: ReadonlyMap<string, readonly RepairHint[]> = new Map<string, readonly RepairHint[]>([
  ['retention-capacity-exhausted', CAPACITY_REPAIR],
  ['retention-refused-frontier-limit', FRONTIER_LIMIT_REPAIR],
  ['write-outcome-too-large', OUTCOME_TOO_LARGE_REPAIR],
]);

/** The repair hints of an unpublished write's cause, so a receipt rebuilt from a finalized outcome has the same ones. */
export function repairHintsFor(cause: string): readonly RepairHint[] {
  return REPAIRS.get(cause) ?? [];
}
