import { describe, expect, it } from 'vitest';
import Coordinate from '../../../../src/domain/api/Coordinate.ts';
import IndeterminateWriteReceipt from '../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import {
  PUBLICATION_STATUSES,
  type PublicationStatus,
} from '../../../../src/domain/api/PublicationStatus.ts';
import RetainedWriteReceipt from '../../../../src/domain/api/RetainedWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../../../src/domain/api/UnretainedWriteReceipt.ts';
import WriteAdmission from '../../../../src/domain/api/WriteAdmission.ts';
import WriteOccurrence from '../../../../src/domain/api/WriteOccurrence.ts';
import WritePublication from '../../../../src/domain/api/WritePublication.ts';
import type { WriteReceipt } from '../../../../src/domain/api/WriteReceipt.ts';

const VALID_COORDINATE = Coordinate.parse(
  `warp-observation:1:${'a'.repeat(32)}:${'b'.repeat(64)}:${'c'.repeat(64)}`,
);
const ADMISSION = new WriteAdmission('derived', []);
const OCCURRENCES = [new WriteOccurrence(0, 'task:api')];
const PUBLICATION = new WritePublication('d'.repeat(40));

describe('three-state PublicationStatus on write receipts (#1453)', () => {
  it('exposes the frozen canonical three-state PublicationStatus set', () => {
    expect(PUBLICATION_STATUSES).toEqual(['published', 'unpublished', 'unknown']);
    expect(Object.isFrozen(PUBLICATION_STATUSES)).toBe(true);
  });

  it('classifies RetainedWriteReceipt as published and keeps it frozen', () => {
    const receipt = new RetainedWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      outcome: ADMISSION,
      occurrences: OCCURRENCES,
      publication: PUBLICATION,
      coordinate: VALID_COORDINATE,
    });

    expect(receipt.publicationStatus).toBe('published');
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it.each([
    { label: 'retention-refused with attempt', retention: 'retention-refused', attempt: 'a'.repeat(32) },
    { label: 'evidence-too-large without attempt', retention: 'evidence-too-large', attempt: null },
    { label: 'retention-capacity-exhausted with attempt', retention: 'retention-capacity-exhausted', attempt: 'e'.repeat(32) },
  ])('classifies UnretainedWriteReceipt ($label) as published and keeps it frozen', ({ retention, attempt }) => {
    const receipt = new UnretainedWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      outcome: ADMISSION,
      occurrences: OCCURRENCES,
      publication: PUBLICATION,
      retention,
      attempt,
    });

    expect(receipt.publicationStatus).toBe('published');
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it.each([
    'stale-predecessor',
    'access-denied: write-refused',
    'retention-unavailable',
    'retention-refused-frontier-limit',
  ])('classifies UnpublishedWriteReceipt (%s) as unpublished and keeps it frozen', (cause) => {
    const receipt = new UnpublishedWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      cause,
    });

    expect(receipt.publicationStatus).toBe('unpublished');
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it('classifies IndeterminateWriteReceipt as published when publication is chain-verified', () => {
    const receipt = new IndeterminateWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      attempt: 'f'.repeat(32),
      requirement: 'settlement-unresolved',
      publication: PUBLICATION,
    });

    expect(receipt.publication).toBe(PUBLICATION);
    expect(receipt.publicationStatus).toBe('published');
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it('classifies IndeterminateWriteReceipt as unknown when publication is absent or null', () => {
    const omitted = new IndeterminateWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      attempt: '1'.repeat(32),
      requirement: 'publication-unresolved',
    });
    const explicitNull = new IndeterminateWriteReceipt({
      graph: 'tasks',
      writer: 'planner',
      attempt: '2'.repeat(32),
      requirement: 'publication-walk-exhausted',
      publication: null,
    });

    expect(omitted.publication).toBeNull();
    expect(omitted.publicationStatus).toBe('unknown');
    expect(Object.isFrozen(omitted)).toBe(true);

    expect(explicitNull.publication).toBeNull();
    expect(explicitNull.publicationStatus).toBe('unknown');
    expect(Object.isFrozen(explicitNull)).toBe(true);
  });

  it('maps all five write-receipt variants exhaustively onto PublicationStatus', () => {
    const table: ReadonlyArray<readonly [WriteReceipt, PublicationStatus]> = [
      [
        new RetainedWriteReceipt({
          graph: 'tasks',
          writer: 'planner',
          outcome: ADMISSION,
          occurrences: OCCURRENCES,
          publication: PUBLICATION,
          coordinate: VALID_COORDINATE,
        }),
        'published',
      ],
      [
        new UnretainedWriteReceipt({
          graph: 'tasks',
          writer: 'planner',
          outcome: ADMISSION,
          occurrences: OCCURRENCES,
          publication: PUBLICATION,
          retention: 'retention-refused',
          attempt: '3'.repeat(32),
        }),
        'published',
      ],
      [
        new UnpublishedWriteReceipt({
          graph: 'tasks',
          writer: 'planner',
          cause: 'stale-predecessor',
        }),
        'unpublished',
      ],
      [
        new IndeterminateWriteReceipt({
          graph: 'tasks',
          writer: 'planner',
          attempt: '4'.repeat(32),
          requirement: 'settlement-unresolved',
          publication: PUBLICATION,
        }),
        'published',
      ],
      [
        new IndeterminateWriteReceipt({
          graph: 'tasks',
          writer: 'planner',
          attempt: '5'.repeat(32),
          requirement: 'publication-unresolved',
          publication: null,
        }),
        'unknown',
      ],
    ];

    const observed = new Set<PublicationStatus>();
    for (const [receipt, expected] of table) {
      expect(receipt.publicationStatus).toBe(expected);
      expect(PUBLICATION_STATUSES).toContain(receipt.publicationStatus);
      observed.add(receipt.publicationStatus);
    }
    expect([...observed].sort()).toEqual([...PUBLICATION_STATUSES].sort());
  });
});
