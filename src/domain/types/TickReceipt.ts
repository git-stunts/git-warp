/**
 * TickReceipt — immutable record of per-operation outcomes from a single patch application.
 *
 * A tick receipt captures what happened to each operation in a patch during
 * materialization: whether it was applied, superseded by a concurrent write,
 * or redundant (already present in the state).
 *
 * This is a type definition only — emission logic lives in LH/RECEIPTS/2.
 *
 * @module TickReceipt
 * @see Paper II, Section 5 — Tick receipts: event posets recording accepted/rejected matches
 */

import WarpError from '../errors/WarpError.ts';
import { EventId } from '../utils/EventId.ts';
import { requireNonEmptyString } from '../utils/scalarValidation.ts';

// ============================================================================
// Constants
// ============================================================================

/**
 * Valid operation types that can appear in a tick receipt.
 */
export const OP_TYPES: readonly string[] = Object.freeze([
  'NodeAdd',
  'NodeTombstone',
  'EdgeAdd',
  'EdgeTombstone',
  'PropSet',
  'NodePropSet',
  'EdgePropSet',
  'PropertyClear',
  'BlobValue',
  'ReferenceAttach',
]);

/**
 * Valid result values for an operation outcome.
 */
export const RESULT_TYPES: readonly string[] = Object.freeze([
  'applied',
  'superseded',
  'redundant',
]);

// ============================================================================
// Validation Helpers
// ============================================================================

const opTypeSet = new Set(OP_TYPES);
const resultTypeSet = new Set(RESULT_TYPES);

/**
 * Asserts that a value is a non-null object.
 */
function isObject(value: unknown): value is Record<string, unknown> { // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  return value !== null && typeof value === 'object';
}

/**
 * Validates a single operation outcome entry.
 *
 * @throws If validation fails
 */
function validateOp(op: unknown, index: number): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!isObject(op)) {
    throw new WarpError(`ops[${index}] must be an object`, 'E_VALIDATION');
  }

  const entry = op;
  validateOpType(entry['op'], index);
  validateOpTarget(entry['target'], index);
  validateOpResult(entry['result'], index);

  if (entry['reason'] !== undefined && typeof entry['reason'] !== 'string') {
    throw new WarpError(`ops[${index}].reason must be a string or undefined`, 'E_VALIDATION');
  }
}

/**
 * Validates the previous-version link of an operation outcome (#1334) and
 * returns a frozen copy. An empty array is a first write.
 *
 * @throws If the link is not an array of EventIds
 */
function frozenPreviousEvents(previous: readonly EventId[], i: number): readonly EventId[] {
  if (!Array.isArray(previous) || !previous.every((event) => event instanceof EventId)) {
    throw new WarpError(`ops[${i}].previous must be an array of EventIds or undefined`, 'E_VALIDATION');
  }
  return Object.freeze([...previous]);
}

/**
 * Validates that an operation type is one of the allowed OP_TYPES.
 *
 * Valid operation types correspond to the eight receipt operation types:
 * NodeAdd, NodeTombstone, EdgeAdd, EdgeTombstone, PropSet, NodePropSet,
 * EdgePropSet, and BlobValue.
 *
 * @example
 * validateOpType('NodeAdd', 0); // OK
 * validateOpType('InvalidOp', 0); // throws Error
 * validateOpType(123, 0); // throws Error
 */
function validateOpType(value: unknown, i: number): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (typeof value !== 'string' || !opTypeSet.has(value)) {
    throw new WarpError(`ops[${i}].op must be one of: ${OP_TYPES.join(', ')}`, 'E_VALIDATION');
  }
}

/**
 * Validates that an operation target is a non-empty string.
 *
 * The target identifies what entity was affected by the operation:
 * - For node operations: the node ID (e.g., "user:alice")
 * - For edge operations: the edge key (e.g., "user:alice\0user:bob\0follows")
 * - For property operations: the property key (e.g., "user:alice\0name")
 *
 * @example
 * validateOpTarget('user:alice', 0); // OK
 * validateOpTarget('', 0); // throws Error
 * validateOpTarget(null, 0); // throws Error
 */
function validateOpTarget(value: unknown, i: number): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (typeof value !== 'string' || value.length === 0) {
    throw new WarpError(`ops[${i}].target must be a non-empty string`, 'E_VALIDATION');
  }
}

/**
 * Validates that an operation result is one of the allowed RESULT_TYPES.
 *
 * Valid results describe the outcome of applying the operation:
 * - `'applied'`: The operation was successfully applied to the state
 * - `'superseded'`: The operation was overridden by a concurrent write
 *   (e.g., LWW register where another writer had a higher timestamp)
 * - `'redundant'`: The operation had no effect because the state already
 *   reflected it (e.g., adding a node that was already present)
 *
 * @example
 * validateOpResult('applied', 0); // OK
 * validateOpResult('superseded', 1); // OK
 * validateOpResult('failed', 0); // throws Error
 */
function validateOpResult(value: unknown, i: number): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (typeof value !== 'string' || !resultTypeSet.has(value)) {
    throw new WarpError(`ops[${i}].result must be one of: ${RESULT_TYPES.join(', ')}`, 'E_VALIDATION');
  }
}

// ============================================================================
// Factory
// ============================================================================

type OpResult = 'applied' | 'superseded' | 'redundant';

export type OpOutcome = {
  op: string;
  target: string;
  result: OpResult;
  reason?: string;
  /**
   * The previous-version link of an applied property set or clear (#1334): the events
   * of the versions that the write's basis held. An empty array is a first write.
   * The field is absent when the write recorded no link (an old patch), and on
   * every other operation; the absence is never proof of a first write.
   */
  previous?: readonly EventId[];
};

/**
 * TickReceipt — immutable record of per-operation outcomes from a single patch.
 */
export class TickReceipt {
  /** Lamport timestamp of the patch */
  readonly lamport: number;

  /** Per-operation outcomes (frozen) */
  readonly ops: ReadonlyArray<Readonly<OpOutcome>>;

  /** SHA of the patch commit */
  readonly patchSha: string;

  /** Writer ID that produced the patch */
  readonly writer: string;

  /**
   * Creates an immutable TickReceipt.
   *
   * @throws If any field is invalid
   */
  constructor({ patchSha, writer, lamport, ops }: { patchSha: string; writer: string; lamport: number; ops: OpOutcome[] }) {
    requireNonEmptyString(patchSha, 'patchSha');
    requireNonEmptyString(writer, 'writer');
    assertNonNegativeInt(lamport);
    assertOpsArray(ops);

    this.lamport = lamport;
    this.ops = freezeOps(ops);
    this.patchSha = patchSha;
    this.writer = writer;
    Object.freeze(this);
  }
}

/**
 * Creates an immutable TickReceipt.
 */
export function createTickReceipt({ patchSha, writer, lamport, ops }: { patchSha: string; writer: string; lamport: number; ops: OpOutcome[] }): TickReceipt {
  return new TickReceipt({ patchSha, writer, lamport, ops });
}

/**
 * Asserts that lamport is a non-negative integer.
 */
function assertNonNegativeInt(value: unknown): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new WarpError('lamport must be a non-negative integer', 'E_VALIDATION');
  }
}

/**
 * Asserts that ops is a valid array and validates each entry.
 */
function assertOpsArray(ops: unknown): void { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!Array.isArray(ops)) {
    throw new WarpError('ops must be an array', 'E_VALIDATION');
  }
  for (let i = 0; i < ops.length; i++) {
    validateOp(ops[i], i);
  }
}

/**
 * Builds a frozen, defensively-copied array of operation outcomes.
 */
function freezeOps(ops: OpOutcome[]): ReadonlyArray<Readonly<OpOutcome>> {
  return Object.freeze(
    ops.map((o, index) => {
      const entry: OpOutcome = { op: o.op, target: o.target, result: o.result };
      if (o.reason !== undefined) {
        entry.reason = o.reason;
      }
      if (o.previous !== undefined) {
        entry.previous = frozenPreviousEvents(o.previous, index);
      }
      return Object.freeze(entry);
    }),
  );
}
