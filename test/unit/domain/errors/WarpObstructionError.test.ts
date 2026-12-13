import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../../../../src/domain/api/CancelledObservationReceipt.ts';
import CompletedObservationReceipt from '../../../../src/domain/api/CompletedObservationReceipt.ts';
import Coordinate from '../../../../src/domain/api/Coordinate.ts';
import FailedObservationReceipt from '../../../../src/domain/api/FailedObservationReceipt.ts';
import IndeterminateWriteReceipt from '../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import type { PublicationStatus } from '../../../../src/domain/api/PublicationStatus.ts';
import RefusedObservationReceipt from '../../../../src/domain/api/RefusedObservationReceipt.ts';
import RetainedWriteReceipt from '../../../../src/domain/api/RetainedWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../../../src/domain/api/UnretainedWriteReceipt.ts';
import WriteAdmission from '../../../../src/domain/api/WriteAdmission.ts';
import WriteOccurrence from '../../../../src/domain/api/WriteOccurrence.ts';
import WritePublication from '../../../../src/domain/api/WritePublication.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import WarpObstructionError, {
  type ObstructionReceipt,
} from '../../../../src/domain/errors/WarpObstructionError.ts';

const VALID_COORDINATE = Coordinate.parse(
  `warp-observation:1:${'a'.repeat(32)}:${'b'.repeat(64)}:${'c'.repeat(64)}`,
);
const ADMISSION = new WriteAdmission('derived', []);
const OCCURRENCES = [new WriteOccurrence(0, 'task:api')];
const PUBLICATION = new WritePublication('d'.repeat(40));

const READ_FIELDS = {
  graph: 'tasks',
  observer: 'audit:agent-1',
  purpose: 'audit:investigation:1',
  question: 'node.property/v1',
  records: 2,
};

function createObstructingReceipts(): ReadonlyArray<{
  readonly label: string;
  readonly receipt: ObstructionReceipt;
  readonly expectedStatus: PublicationStatus | null;
  readonly expectedCode: string;
  readonly expectedKind: string;
}> {
  return [
    {
      label: 'UnretainedWriteReceipt',
      receipt: new UnretainedWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        outcome: ADMISSION,
        occurrences: OCCURRENCES,
        publication: PUBLICATION,
        retention: 'retention-refused',
        attempt: '1'.repeat(32),
      }),
      expectedStatus: 'published',
      expectedCode: 'E_WRITE_UNRETAINED',
      expectedKind: 'UnretainedWriteReceipt',
    },
    {
      label: 'UnpublishedWriteReceipt',
      receipt: new UnpublishedWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        cause: 'access-denied: write-refused',
      }),
      expectedStatus: 'unpublished',
      expectedCode: 'E_WRITE_UNPUBLISHED',
      expectedKind: 'UnpublishedWriteReceipt',
    },
    {
      label: 'IndeterminateWriteReceipt (verified publication)',
      receipt: new IndeterminateWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        attempt: '2'.repeat(32),
        requirement: 'settlement-unresolved',
        publication: PUBLICATION,
      }),
      expectedStatus: 'published',
      expectedCode: 'E_WRITE_INDETERMINATE_PUBLISHED',
      expectedKind: 'IndeterminateWriteReceipt',
    },
    {
      label: 'IndeterminateWriteReceipt (unknown publication)',
      receipt: new IndeterminateWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        attempt: '3'.repeat(32),
        requirement: 'publication-unresolved',
        publication: null,
      }),
      expectedStatus: 'unknown',
      expectedCode: 'E_WRITE_PUBLICATION_UNKNOWN',
      expectedKind: 'IndeterminateWriteReceipt',
    },
    {
      label: 'CancelledObservationReceipt',
      receipt: new CancelledObservationReceipt({ ...READ_FIELDS, cause: 'cancelled' }),
      expectedStatus: null,
      expectedCode: 'E_READ_CANCELLED',
      expectedKind: 'CancelledObservationReceipt',
    },
    {
      label: 'RefusedObservationReceipt',
      receipt: new RefusedObservationReceipt({ ...READ_FIELDS, cause: 'access-denied' }),
      expectedStatus: null,
      expectedCode: 'E_READ_REFUSED',
      expectedKind: 'RefusedObservationReceipt',
    },
    {
      label: 'FailedObservationReceipt',
      receipt: new FailedObservationReceipt({
        ...READ_FIELDS,
        cause: 'store-unavailable',
        repairHints: [{ code: 'HINT_RETRY', message: 'retry-later' }],
      }),
      expectedStatus: null,
      expectedCode: 'E_READ_FAILED',
      expectedKind: 'FailedObservationReceipt',
    },
    {
      label: 'BudgetExhaustedObservationReceipt',
      receipt: new BudgetExhaustedObservationReceipt({ ...READ_FIELDS, cause: 'budget-exhausted' }),
      expectedStatus: null,
      expectedCode: 'E_READ_BUDGET_EXHAUSTED',
      expectedKind: 'BudgetExhaustedObservationReceipt',
    },
  ];
}

describe('WarpObstructionError (#1453)', () => {
  it('extends WarpError, freezes error and metadata, and preserves exact receipt identity', () => {
    const cases = createObstructingReceipts();
    const seenCodes = new Set<string>();

    for (const entry of cases) {
      const error = new WarpObstructionError(entry.receipt);

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(WarpError);
      expect(error).toBeInstanceOf(WarpObstructionError);
      expect(error.name).toBe('WarpObstructionError');
      expect(error.stack).toBeDefined();
      expect(error.receipt).toBe(entry.receipt);
      expect(error.publicationStatus).toBe(entry.expectedStatus);
      expect(error.code).toBe(entry.expectedCode);
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.context.receiptKind).toBe(entry.expectedKind);
      expect(error.context.publicationStatus).toBe(entry.expectedStatus);
      expect(Object.isFrozen(error)).toBe(true);
      expect(Object.isFrozen(error.context)).toBe(true);

      seenCodes.add(error.code);
    }

    expect(seenCodes.size).toBe(cases.length);
  });

  it('distinguishes publication uncertainty from published, unpublished, and read obstructions', () => {
    const unknownError = new WarpObstructionError(
      new IndeterminateWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        attempt: '4'.repeat(32),
        requirement: 'publication-unresolved',
      }),
    );
    const verifiedIndeterminateError = new WarpObstructionError(
      new IndeterminateWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        attempt: '5'.repeat(32),
        requirement: 'settlement-unresolved',
        publication: PUBLICATION,
      }),
    );
    const unretainedError = new WarpObstructionError(
      new UnretainedWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        outcome: ADMISSION,
        occurrences: OCCURRENCES,
        publication: PUBLICATION,
        retention: 'evidence-too-large',
        attempt: null,
      }),
    );
    const unpublishedError = new WarpObstructionError(
      new UnpublishedWriteReceipt({
        graph: 'tasks',
        writer: 'planner',
        cause: 'stale-predecessor',
      }),
    );
    const readRefusedError = new WarpObstructionError(
      new RefusedObservationReceipt({ ...READ_FIELDS, cause: 'access-denied' }),
    );

    const codes = [
      unknownError.code,
      verifiedIndeterminateError.code,
      unretainedError.code,
      unpublishedError.code,
      readRefusedError.code,
    ];
    expect(new Set(codes).size).toBe(codes.length);
    expect(unknownError.publicationStatus).toBe('unknown');
    expect(verifiedIndeterminateError.publicationStatus).toBe('published');
    expect(unretainedError.publicationStatus).toBe('published');
    expect(unpublishedError.publicationStatus).toBe('unpublished');
    expect(readRefusedError.publicationStatus).toBeNull();
  });

  it('accepts an optional custom message and falls back when empty or non-string', () => {
    const receipt = new UnpublishedWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      cause: 'stale-predecessor',
    });
    const custom = new WarpObstructionError(receipt, 'Custom write obstruction summary');
    const emptyFallback = new WarpObstructionError(receipt, '');
    // @ts-expect-error Untyped caller passed null as custom message.
    const nullFallback = new WarpObstructionError(receipt, null);
    // @ts-expect-error Untyped caller passed a non-string custom message.
    const numberFallback = new WarpObstructionError(receipt, 42);

    expect(custom.message).toBe('Custom write obstruction summary');
    expect(custom.code).toBe('E_WRITE_UNPUBLISHED');
    expect(custom.publicationStatus).toBe('unpublished');
    expect(custom.receipt).toBe(receipt);
    expect(emptyFallback.message).toContain('stale-predecessor');
    expect(nullFallback.message).toContain('stale-predecessor');
    expect(numberFallback.message).toContain('stale-predecessor');
  });

  it('preserves publicationStatus and receipt identity through serialization', () => {
    const receipt = new IndeterminateWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      attempt: '6'.repeat(32),
      requirement: 'publication-unresolved',
    });
    const error = new WarpObstructionError(receipt);
    const json = error.toJSON();

    expect(Object.isFrozen(json)).toBe(true);
    expect(json.name).toBe('WarpObstructionError');
    expect(json.code).toBe('E_WRITE_PUBLICATION_UNKNOWN');
    expect(json.publicationStatus).toBe('unknown');
    expect(json.receiptKind).toBe('IndeterminateWriteReceipt');
    expect(json.receipt).toBe(receipt);
    expect(json.context).toBe(error.context);

    const serialized = JSON.stringify(error);
    expect(serialized).toContain('"publicationStatus":"unknown"');
    expect(serialized).toContain('"receiptKind":"IndeterminateWriteReceipt"');
    expect(serialized).toContain('"code":"E_WRITE_PUBLICATION_UNKNOWN"');
    expect(serialized).toContain(`"attempt":"${'6'.repeat(32)}"`);
  });

  it('rejects retained write receipts, completed read receipts, and non-receipt values cleanly', () => {
    const retained = new RetainedWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      outcome: ADMISSION,
      occurrences: OCCURRENCES,
      publication: PUBLICATION,
      coordinate: VALID_COORDINATE,
    });
    const completed = new CompletedObservationReceipt(READ_FIELDS);

    const invalidInputs = [
      retained,
      completed,
      null,
      undefined,
      'not-a-receipt',
      42,
      { operation: 'write', publicationStatus: 'unpublished', cause: 'forged' },
    ];

    for (const invalid of invalidInputs) {
      let caught: Error | null = null;
      try {
        // @ts-expect-error Untyped caller passed a non-obstructing or forged value.
        new WarpObstructionError(invalid);
      } catch (error) {
        caught = error instanceof Error ? error : null;
      }
      expect(caught).toBeInstanceOf(WarpError);
      expect(caught).not.toBeInstanceOf(WarpObstructionError);
      expect(caught instanceof WarpError ? caught.code : null).toBe('E_OBSTRUCTION_RECEIPT_INVALID');
    }
  });
});
