import { describe, expect, it } from 'vitest';
import ErrorCodeCensus from '../../../scripts/error-codes/ErrorCodeCensus.ts';
import ErrorCodePolicy from '../../../scripts/error-codes/ErrorCodePolicy.ts';
import ErrorCodeSourceScan from '../../../scripts/error-codes/ErrorCodeSourceScan.ts';
import { readErrorCodePolicy, readSourceTreeCensus } from '../../../scripts/error-codes/SourceTreeErrorCodes.ts';

/** Each throw form, plus look-alikes the scan must ignore. */
const THROWS = [
  "throw new QueryError('no path', 'E_NO_PATH');",
  "throw new StrandError('corrupt', { code: 'E_STRAND_CORRUPT', context: {} });",
  "throw new WarpError('Bad', 'E_A_B', { context: { code: 'E_IN_CONTEXT' } });",
  "class FooError extends WarpError { constructor(message: string) { super(message, 'FOO_ERROR'); } }",
  "class Foo extends Base { constructor() { super('x', 'NOT_A_CODE_SITE'); } }",
  "throw new WarpError('MESSAGE_SHAPED', 'E_SECOND');",
  "if (error.code === 'E_COMPARED') { throw new Thing('x', 'NOT_AN_ERROR'); }",
  "const host = { code: 'ENOENT' };",
].join('\n');

const OWNERS = [
  "class StrandError extends WarpError { static readonly E_STRAND_CORRUPT = 'E_STRAND_CORRUPT'; static readonly LABEL = 'Strand'; }",
  "class RuntimeOpenErrorCodes { static readonly E_RUNTIME_OPEN = 'E_RUNTIME_OPEN'; }",
  "class Settings { static readonly E_NOT_OWNED = 'E_NOT_OWNED'; }",
  "class BarError { readonly E_INSTANCE = 'E_INSTANCE'; static E_MUTABLE = 'E_MUTABLE'; }",
].join('\n');

function census(...sources: readonly string[]): ErrorCodeCensus {
  return new ErrorCodeCensus(sources.map((source, index) => ErrorCodeSourceScan.of(`src/f${String(index)}.ts`, source)));
}

function policy(pending: readonly string[], pinned: readonly string[]): ErrorCodePolicy {
  const parsed = ErrorCodePolicy.parse(pending.join('\n'), pinned.join('\n'));
  if (typeof parsed === 'string') {
    throw new TypeError(parsed);
  }
  return parsed;
}

describe('ErrorCodeSourceScan', () => {
  it('finds code literals after the message of an error construction, a super call in an error class, and code properties', () => {
    const scan = ErrorCodeSourceScan.of('src/throws.ts', THROWS);

    expect(scan.literals.map(({ line, code }) => `${String(line)} ${code}`)).toEqual([
      '1 E_NO_PATH', '2 E_STRAND_CORRUPT', '3 E_A_B', '3 E_IN_CONTEXT', '4 FOO_ERROR', '6 E_SECOND',
    ]);
    expect(scan.literals[0]?.where()).toBe('src/throws.ts:1');
    expect(scan.constants).toEqual([]);
  });

  it('finds static readonly codes of error classes and family code classes only', () => {
    const scan = ErrorCodeSourceScan.of('src/owners.ts', OWNERS);

    expect(scan.constants.map(({ owner, name, code }) => `${owner}.${name}=${code}`)).toEqual([
      'StrandError.E_STRAND_CORRUPT=E_STRAND_CORRUPT', 'RuntimeOpenErrorCodes.E_RUNTIME_OPEN=E_RUNTIME_OPEN',
    ]);
    expect(scan.literals).toEqual([]);
  });
});

describe('ErrorCodePolicy', () => {
  it('reads one code per line and skips blank lines and comments', () => {
    const parsed = policy(['# pending', '', 'E_A_B', ' NO_PATH '], ['E_A_B']);

    expect([...parsed.pending]).toEqual(['E_A_B', 'NO_PATH']);
    expect([...parsed.pinned]).toEqual(['E_A_B']);
  });

  it.each([
    ['a line that is not a code', 'E_A_B\nnot a code', '', 'pending list: line "not a code" is not a new error code'],
    ['a code listed twice', 'E_A_B', 'E_A_B\nE_A_B', 'pinned list: line "E_A_B" is not a new error code'],
  ])('refuses %s', (_name, pending, pinned, reason) => {
    expect(ErrorCodePolicy.parse(pending, pinned)).toBe(reason);
  });
});

describe('ErrorCodeCensus', () => {
  const sources = [THROWS, OWNERS] as const;
  const emitted = ['E_A_B', 'E_IN_CONTEXT', 'E_NO_PATH', 'E_RUNTIME_OPEN', 'E_SECOND', 'E_STRAND_CORRUPT', 'FOO_ERROR'];

  it('lists literal codes and every emitted value in code-unit order', () => {
    expect(census(...sources).literalCodes()).toEqual(['E_A_B', 'E_IN_CONTEXT', 'E_NO_PATH', 'E_SECOND', 'E_STRAND_CORRUPT', 'FOO_ERROR']);
    expect(census(...sources).emittedCodes()).toEqual(emitted);
  });

  it('passes when every literal is pending without an owner and every value is pinned', () => {
    expect(census(THROWS).violations(policy(census(THROWS).literalCodes(), census(THROWS).emittedCodes()))).toEqual([]);
  });

  it('names each literal that is not pending, with the owner constant to use when one exists', () => {
    const pending = ['E_A_B', 'E_IN_CONTEXT', 'E_SECOND', 'FOO_ERROR'];

    expect(census(...sources).violations(policy(pending, emitted))).toEqual([
      'src/f0.ts:1: code E_NO_PATH is a literal and has no owner constant; add one on its error class or family code class',
      'src/f0.ts:2: code E_STRAND_CORRUPT is a literal; use StrandError.E_STRAND_CORRUPT',
    ]);
  });

  it('makes the pending list shrink: a code with no literal site, or with an owner, must leave it', () => {
    const adopted = census("throw new StrandError('c', { code: StrandError.E_STRAND_CORRUPT });", OWNERS);
    const stillLiteral = census("throw new StrandError('c', { code: 'E_STRAND_CORRUPT' });", OWNERS);

    expect(adopted.violations(policy(['E_STRAND_CORRUPT'], ['E_RUNTIME_OPEN', 'E_STRAND_CORRUPT']))).toEqual([
      'pending code E_STRAND_CORRUPT has no literal site; delete it from the pending list',
      'pending code E_STRAND_CORRUPT has an owner constant; adopt its literal sites and delete it from the pending list',
    ]);
    expect(stillLiteral.violations(policy(['E_STRAND_CORRUPT'], ['E_RUNTIME_OPEN', 'E_STRAND_CORRUPT']))).toEqual([
      'pending code E_STRAND_CORRUPT has an owner constant; adopt its literal sites and delete it from the pending list',
    ]);
  });

  it('refuses a code with two owners', () => {
    const twice = census("class AError { static readonly E_X_Y = 'E_X_Y'; }", "class BError { static readonly SAME = 'E_X_Y'; }");

    expect(twice.violations(policy([], ['E_X_Y']))).toEqual(['code E_X_Y has 2 owners: AError.E_X_Y, BError.SAME']);
  });

  it('pins every value: a new value and a lost value both fail', () => {
    expect(census(OWNERS).violations(policy([], ['E_RUNTIME_OPEN', 'E_GONE']))).toEqual([
      'code E_STRAND_CORRUPT is emitted but not pinned; codes keep their values (#265)',
      'pinned code E_GONE is no longer emitted; delete it from the pinned list only when the code is retired on purpose',
    ]);
  });
});

describe('the error codes of src/', () => {
  // Oracle: every code src/ passes as a literal is still pending adoption, each
  // pending code still has a literal site and no owner, no code has two owners,
  // and the emitted values equal the values pinned at the base commit.
  it('follow the adoption policy of #265', () => {
    const root = process.cwd();
    const parsed = readErrorCodePolicy(root);

    expect(typeof parsed === 'string' ? [parsed] : readSourceTreeCensus(root).violations(parsed)).toEqual([]);
  });
});
