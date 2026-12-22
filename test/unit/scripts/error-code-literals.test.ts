import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import ErrorCodeCensus from '../../../scripts/error-codes/ErrorCodeCensus.ts';
import runErrorCodeCheck from '../../../scripts/error-codes/ErrorCodeCheckCommand.ts';
import ErrorCodeCheckResult from '../../../scripts/error-codes/ErrorCodeCheckResult.ts';
import ErrorCodePolicy from '../../../scripts/error-codes/ErrorCodePolicy.ts';
import ErrorCodeSourceScan from '../../../scripts/error-codes/ErrorCodeSourceScan.ts';
import { PENDING_LIST, PINNED_LIST } from '../../../scripts/error-codes/SourceTreeErrorCodes.ts';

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
  'throw new FooError;',
  "const Anonymous = class extends WarpError { constructor() { super('m', 'E_ANONYMOUS_CLASS'); } };",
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

  it('names the error classes that throw each literal code', () => {
    const shared = [
      "throw new WarpError('w', { code: 'E_NO_PATH' });",
      "fail({ code: 'E_HELPER_CODE' });",
      "const spec = { code: 'E_TOP_LEVEL' };",
      "const made = new Thing({ code: 'E_NOT_AN_ERROR_CLASS' });",
      "throw new errors.CustomError('m', { code: 'E_NAMESPACED' });",
    ].join('\n');

    expect(census(THROWS, shared).throwerLines()).toEqual([
      'E_A_B\tWarpError', 'E_HELPER_CODE\t?', 'E_IN_CONTEXT\tWarpError', 'E_NAMESPACED\t?', 'E_NOT_AN_ERROR_CLASS\t?',
      'E_NO_PATH\tQueryError,WarpError', 'E_SECOND\tWarpError', 'E_STRAND_CORRUPT\tStrandError', 'E_TOP_LEVEL\t?', 'FOO_ERROR\tFooError',
    ]);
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

/** The codes a policy list file names, in file order. */
function listed(root: string, list: string): readonly string[] {
  return readFileSync(join(root, list), 'utf8').split('\n').filter((line) => line !== '' && !line.startsWith('#'));
}

describe('the error codes of src/', () => {
  const root = process.cwd();

  // Oracle: every code src/ passes as a literal is still pending adoption, each
  // pending code still has a literal site and no owner, no code has two owners,
  // and the emitted values equal the values pinned at the base commit.
  it('follow the adoption policy of #265', () => {
    expect(runErrorCodeCheck(root, [])).toEqual(new ErrorCodeCheckResult(0, 'error codes: every literal is pending and every value is pinned\n', ''));
  });

  it('print the pending and pinned lists exactly as the policy files hold them', () => {
    expect(runErrorCodeCheck(root, ['pending']).stdout).toBe(`${listed(root, PENDING_LIST).join('\n')}\n`);
    expect(runErrorCodeCheck(root, ['pinned']).stdout).toBe(`${listed(root, PINNED_LIST).join('\n')}\n`);
  });

  it('print one thrower line for each pending code', () => {
    const lines = runErrorCodeCheck(root, ['throwers']).stdout.trimEnd().split('\n');

    expect(lines.map((line) => line.split('\t')[0])).toEqual(listed(root, PENDING_LIST));
  });
});

describe('runErrorCodeCheck on a repository that breaks the policy', () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function repository(source: string, pending: string, pinned: string): string {
    const root = mkdtempSync(join(tmpdir(), 'error-code-check-'));
    roots.push(root);
    mkdirSync(join(root, 'src', 'domain'), { recursive: true });
    mkdirSync(join(root, 'policy'));
    writeFileSync(join(root, 'src', 'domain', 'thrower.ts'), source);
    writeFileSync(join(root, 'src', 'domain', 'types.d.ts'), "declare const SKIPPED: 'E_IN_DECLARATION';\nthrow new WarpError('x', 'E_IN_DECLARATION');\n");
    writeFileSync(join(root, PENDING_LIST), pending);
    writeFileSync(join(root, PINNED_LIST), pinned);
    return root;
  }

  it('exits 1 and names every violation on stderr', () => {
    const root = repository("throw new WarpError('bad', 'E_NEW_CODE');\n", '', 'E_GONE\n');

    expect(runErrorCodeCheck(root, [])).toEqual(new ErrorCodeCheckResult(1, '', [
      'src/domain/thrower.ts:1: code E_NEW_CODE is a literal and has no owner constant; add one on its error class or family code class\n',
      'code E_NEW_CODE is emitted but not pinned; codes keep their values (#265)\n',
      'pinned code E_GONE is no longer emitted; delete it from the pinned list only when the code is retired on purpose\n',
    ].join('')));
  });

  it('exits 1 with the reason when a list does not parse', () => {
    const root = repository('', 'lower_case\n', '');

    expect(runErrorCodeCheck(root, [])).toEqual(new ErrorCodeCheckResult(1, '', 'pending list: line "lower_case" is not a new error code\n'));
  });
});
