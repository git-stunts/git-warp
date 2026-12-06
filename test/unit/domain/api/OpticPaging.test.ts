import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CompleteCoverage from '../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../src/domain/api/ContinuedCoverage.ts';
import EdgesAroundQuestion from '../../../../src/domain/api/EdgesAroundQuestion.ts';
import GrantLimitedContinuedCoverage from '../../../../src/domain/api/GrantLimitedContinuedCoverage.ts';
import OpticQuestion from '../../../../src/domain/api/OpticQuestion.ts';
import PageContinuation from '../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../src/domain/api/PageSize.ts';
import PageSizeContinuedCoverage from '../../../../src/domain/api/PageSizeContinuedCoverage.ts';
import ReadAccounting from '../../../../src/domain/api/ReadAccounting.ts';
import OpticError from '../../../../src/domain/errors/OpticError.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';
import PageSizeError from '../../../../src/domain/errors/PageSizeError.ts';

const READ = { graph: 'g', observer: 'person:reader', purpose: 'tasks:display/v1', question: 'node.edges-around/v1', records: 3 };

describe('Optic paging nouns (#1052)', () => {
  it('validates a page size as a positive safe integer, with a finite default', () => {
    expect(PageSize.of(5)).toMatchObject({ records: 5 });
    expect(Object.isFrozen(PageSize.of(5))).toBe(true);
    expect(PageSize.DEFAULT.records).toBeGreaterThan(0);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => PageSize.of(bad)).toThrow(PageSizeError);
    }
    expect(() => PageSize.of(0)).toThrow(expect.objectContaining({ code: 'E_PAGE_SIZE' }));
    expect(new PageSizeError('x')).toBeInstanceOf(OpticError);
  });

  it('asks for the edges around a node with a validated page size', () => {
    const question = new EdgesAroundQuestion('h', PageSize.of(2));
    expect(question).toBeInstanceOf(OpticQuestion);
    expect(question).toMatchObject({ name: 'node.edges-around/v1', subject: 'h', pageSize: PageSize.of(2) });
    expect(Object.isFrozen(question)).toBe(true);
    expect(new EdgesAroundQuestion('h').pageSize).toBe(PageSize.DEFAULT);
    expect(() => new EdgesAroundQuestion('')).toThrow(OpticQuestionError);
    // A plain object is structurally a PageSize; the runtime check still refuses it.
    expect(() => new EdgesAroundQuestion('h', { records: 2 })).toThrow(PageSizeError);
  });

  it('accounts pages, records and bytes, refusing negative or fractional counts', () => {
    const total = ReadAccounting.NONE.withPage({ records: 4, bytes: 10 }).withPage({ records: 3, bytes: 0 });
    expect(total).toMatchObject({ pages: 2, records: 7, bytes: 10 });
    expect(Object.isFrozen(total)).toBe(true);
    expect(() => new ReadAccounting({ pages: -1, records: 0, bytes: 0 })).toThrow(OpticError);
    expect(() => new ReadAccounting({ pages: 0, records: 0.5, bytes: 0 })).toThrow(OpticError);
  });

  it('gives a completed receipt coverage, complete unless a continuation is given', () => {
    const complete = new CompletedObservationReceipt(READ);
    const continuation = new PageContinuation();
    const continued = new CompletedObservationReceipt({ ...READ, coverage: new PageSizeContinuedCoverage({ continuation, pageSize: PageSize.of(2) }) });

    expect(complete.coverage).toBe(CompleteCoverage.INSTANCE);
    expect(continued.coverage).toBeInstanceOf(ContinuedCoverage);
    expect(continued.coverage instanceof ContinuedCoverage ? continued.coverage.continuation : null).toBe(continuation);
    expect(Object.isFrozen(continuation)).toBe(true);
    // A plain object is structurally a PageContinuation; the runtime check still refuses it.
    expect(() => new PageSizeContinuedCoverage({ continuation: {}, pageSize: PageSize.of(2) })).toThrow(OpticError);
    expect(() => new GrantLimitedContinuedCoverage({ continuation: {}, recordLimit: 5 })).toThrow(OpticError);
  });

  it('names what stopped a continued page by its class, and each class is a ContinuedCoverage (r4799958562)', () => {
    const continuation = new PageContinuation();
    const full = new PageSizeContinuedCoverage({ continuation, pageSize: PageSize.of(2) });
    const limited = new GrantLimitedContinuedCoverage({ continuation, recordLimit: 5 });

    expect(full).toBeInstanceOf(ContinuedCoverage);
    expect(limited).toBeInstanceOf(ContinuedCoverage);
    expect(full).not.toBeInstanceOf(GrantLimitedContinuedCoverage);
    expect(limited).not.toBeInstanceOf(PageSizeContinuedCoverage);
    expect(full.pageSize.records).toBe(2);
    expect(limited.recordLimit).toBe(5);
    expect(Object.isFrozen(full) && Object.isFrozen(limited)).toBe(true);
  });

  it('refuses a page-size continued coverage without a PageSize, and a grant-limited one without a positive integer limit', () => {
    const continuation = new PageContinuation();

    // A plain object is structurally a PageSize; the runtime check still refuses it.
    expect(() => new PageSizeContinuedCoverage({ continuation, pageSize: { records: 2 } })).toThrow(OpticError);
    for (const recordLimit of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => new GrantLimitedContinuedCoverage({ continuation, recordLimit })).toThrow(OpticError);
    }
  });

  it('carries this page\'s bytes and the aggregate up to it on every receipt', () => {
    const aggregate = new ReadAccounting({ pages: 3, records: 17, bytes: 0 });
    const page = new BudgetExhaustedObservationReceipt({ ...READ, cause: 'budget-exhausted', bytes: 0, aggregate });
    const single = new CompletedObservationReceipt({ ...READ, bytes: 8 });

    expect(page).toMatchObject({ records: 3, bytes: 0, aggregate });
    expect(single.aggregate).toEqual(new ReadAccounting({ pages: 1, records: 3, bytes: 8 }));
    expect(() => new CompletedObservationReceipt({ ...READ, bytes: -1 })).toThrow(OpticError);
    expect(() => new CompletedObservationReceipt({ ...READ, aggregate: new ReadAccounting({ pages: 1, records: 2, bytes: 0 }) })).toThrow(OpticError);
    expect(() => new CompletedObservationReceipt({ ...READ, records: 0, aggregate: ReadAccounting.NONE })).toThrow(OpticError);
    expect(() => new CompletedObservationReceipt({ ...READ, bytes: 5, aggregate: new ReadAccounting({ pages: 1, records: 3, bytes: 4 }) })).toThrow(OpticError);
    // A plain object is structurally ReadAccounting; the runtime check still refuses it.
    expect(() => new CompletedObservationReceipt({ ...READ, aggregate: { pages: 1, records: 3, bytes: 0, covers: () => true, withPage: () => ReadAccounting.NONE } })).toThrow(OpticError);
  });
});
