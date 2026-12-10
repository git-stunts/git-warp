import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../../../../src/domain/api/CancelledObservationReceipt.ts';
import CompletedObservationReceipt from '../../../../src/domain/api/CompletedObservationReceipt.ts';
import FailedObservationReceipt from '../../../../src/domain/api/FailedObservationReceipt.ts';
import OpticReceipt from '../../../../src/domain/api/OpticReceipt.ts';
import RefusedObservationReceipt from '../../../../src/domain/api/RefusedObservationReceipt.ts';
import OpticError from '../../../../src/domain/errors/OpticError.ts';

const READ = {
  graph: 'graph-1',
  observer: 'audit:agent-1',
  purpose: 'audit:investigation:1',
  question: 'node.property/v1',
  records: 4,
};

describe('terminal Optic receipts (decision D3)', () => {
  it('builds a frozen completed receipt with no cause', () => {
    const receipt = new CompletedObservationReceipt(READ);
    expect(receipt).toBeInstanceOf(OpticReceipt);
    expect(receipt.operation).toBe('observation');
    expect(receipt.status).toBe('completed');
    expect(receipt).toMatchObject({ graph: 'graph-1', observer: 'audit:agent-1', purpose: 'audit:investigation:1', question: 'node.property/v1', records: 4 });
    expect(receipt.cause).toBeNull();
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it('rejects an unparsed Coordinate on a completed observation', () => {
    // @ts-expect-error The untyped caller passed a string instead of a Coordinate.
    expect(() => new CompletedObservationReceipt({ ...READ, coordinate: 'unparsed' })).toThrow(OpticError);
  });

  it('gives each incomplete status its own frozen class with a cause', () => {
    const variants = [
      [new CancelledObservationReceipt({ ...READ, cause: 'cancelled' }), 'cancelled'],
      [new RefusedObservationReceipt({ ...READ, cause: 'access-denied' }), 'refused'],
      [new FailedObservationReceipt({ ...READ, cause: 'store-unavailable' }), 'failed'],
      [new BudgetExhaustedObservationReceipt({ ...READ, cause: 'budget-exhausted' }), 'budget-exhausted'],
    ] as const;
    for (const [receipt, status] of variants) {
      expect(receipt).toBeInstanceOf(OpticReceipt);
      expect(receipt).not.toBeInstanceOf(CompletedObservationReceipt);
      expect(receipt.status).toBe(status);
      expect(typeof receipt.cause).toBe('string');
      expect(Object.isFrozen(receipt)).toBe(true);
    }
  });

  it('keeps repair hints on a failed receipt only, frozen', () => {
    const hint = { code: 'HINT_AUTH', message: 'renew-credentials' };
    const receipt = new FailedObservationReceipt({ ...READ, cause: 'cone_writer_diverged', repairHints: [hint] });
    expect(receipt.repairHints).toEqual([hint]);
    expect(Object.isFrozen(receipt.repairHints)).toBe(true);
    expect(new FailedObservationReceipt({ ...READ, cause: 'x' }).repairHints).toEqual([]);
    expect(Object.hasOwn(new RefusedObservationReceipt({ ...READ, cause: 'x' }), 'repairHints')).toBe(false);
  });

  it('refuses an incomplete receipt without a cause', () => {
    expect(() => new RefusedObservationReceipt({ ...READ, cause: '' })).toThrow(OpticError);
    expect(() => new CancelledObservationReceipt({ ...READ, cause: '' })).toThrow(OpticError);
    expect(() => new FailedObservationReceipt({ ...READ, cause: '' })).toThrow(OpticError);
    expect(() => new BudgetExhaustedObservationReceipt({ ...READ, cause: '' })).toThrow(OpticError);
  });

  it('refuses an invalid record count', () => {
    expect(() => new CompletedObservationReceipt({ ...READ, records: -1 })).toThrow(OpticError);
    expect(() => new CompletedObservationReceipt({ ...READ, records: 1.5 })).toThrow(OpticError);
  });

  it('refuses empty identity fields', () => {
    expect(() => new CompletedObservationReceipt({ ...READ, graph: '' })).toThrow(OpticError);
    expect(() => new CompletedObservationReceipt({ ...READ, question: '' })).toThrow(OpticError);
  });
});
