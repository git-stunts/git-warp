import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import ErrorCodeCensus from '../../../scripts/error-codes/ErrorCodeCensus.ts';
import runErrorCodeCheck from '../../../scripts/error-codes/ErrorCodeCheckCommand.ts';
import ErrorCodeCheckResult from '../../../scripts/error-codes/ErrorCodeCheckResult.ts';
import { runCheckCommand } from '../../../scripts/error-codes/ErrorCodeCommandLine.ts';
import RecordingProcess from '../../helpers/RecordingProcess.ts';
import ErrorCodePolicy from '../../../scripts/error-codes/ErrorCodePolicy.ts';
import ErrorCodePolicyRefusal from '../../../scripts/error-codes/ErrorCodePolicyRefusal.ts';
import ErrorCodeSourceScan from '../../../scripts/error-codes/ErrorCodeSourceScan.ts';
import { PENDING_LIST, PINNED_LIST } from '../../../scripts/error-codes/SourceTreeErrorCodes.ts';

/** Each form that emits a code, plus look-alikes the scan must ignore. */
const THROWS = [
  "throw new QueryError('no path', 'E_NO_PATH');",
  "throw new StrandError('corrupt', { code: 'E_STRAND_CORRUPT', context: {} });",
  "throw new WarpError('Bad', 'E_A_B', { context: { code: 'E_IN_CONTEXT' } });",
  "class FooError extends WarpError { constructor(message: string) { super(message, 'FOO_ERROR'); } }",
  "class Foo extends Base { constructor() { super('x', 'NOT_A_CODE_SITE'); } }",
  "throw new WriterIdError('INVALID_TYPE', 'writerId must be a string');",
  "if (error.code === 'E_COMPARED') { throw new Thing('x', 'NOT_AN_ERROR'); }",
  "const host = { code: 'ENOENT' };",
  'throw new FooError;',
  "const Anonymous = class extends WarpError { constructor() { super('m', 'E_ANONYMOUS_CLASS'); } };",
  "throw chartError('graph options are required', 'E_CHART_OPTIONS');",
  "logger.info('Sync response metrics', { code: 'SYNC_RESPONSE_METRICS' });",
  "h._logger?.warn('[warp:audit]', { code: 'AUDIT_SKIPPED_DIRTY_STATE' });",
  "const E_TRIE_STORE_MISSING = 'E_TRIE_STORE_MISSING';",
  "const LABEL = 'NOT_AN_E_VALUE'; let later;",
  "class ConeObstruction { readonly code = 'E_CONE_CONTENDED'; readonly kind = 'NOT_E_KIND'; readonly detail: string; }",
  "class Capacity { readonly code = 'CAPACITY_EXCEEDED'; }",
  "registry.register({ code: 'E_REGISTERED' });",
  "class BazError extends WarpError { constructor(m: string, o: Options) { super(m, o.code ?? 'E_BAZ_DEFAULT', o); } }",
  "throw new WarpError('m', ok ? 'E_ONE_WAY' : other || 'E_OTHER_WAY', a && 'NOT_A_DEFAULT');",
].join('\n');

/** Owner classes only: no literal sites. */
const OWNER_CLASSES = [
  "class StrandError extends WarpError { static readonly E_STRAND_CORRUPT = 'E_STRAND_CORRUPT'; static readonly LABEL = 'Strand'; }",
  "class RuntimeOpenErrorCodes { static readonly E_RUNTIME_OPEN = 'E_RUNTIME_OPEN'; }",
].join('\n');

const OWNERS = [
  OWNER_CLASSES,
  "class Settings { static readonly E_NOT_OWNED = 'E_NOT_OWNED'; }",
  "class BarError { readonly E_INSTANCE = 'E_INSTANCE'; static E_MUTABLE = 'E_MUTABLE'; static E_LATER: string; static [KEY] = 'E_COMPUTED'; }",
].join('\n');

const ENTRY = join(process.cwd(), 'scripts', 'error-codes', 'check-error-codes.ts');
const PASSED_OUTPUT = 'error codes: every literal is pending and every value is pinned\n';
const LITERAL_VIOLATION = 'src/domain/thrower.ts:1: code E_LISTED is a literal and has no owner constant; add one on its error class or family code class\n';

function census(...sources: readonly string[]): ErrorCodeCensus {
  return new ErrorCodeCensus(sources.map((source, index) => ErrorCodeSourceScan.of(`src/f${String(index)}.ts`, source)));
}

function policy(pending: readonly string[], pinned: readonly string[]): ErrorCodePolicy {
  const parsed = ErrorCodePolicy.parse(pending.join('\n'), pinned.join('\n'));
  if (parsed instanceof ErrorCodePolicyRefusal) {
    throw new TypeError(parsed.reason);
  }
  return parsed;
}

/** The forms the review of `375a9ae70` found outside the syntactic scan, plus what the census must skip. */
const CENSUS_FORMS = [
  "// throw new WarpError('m', 'E_IN_LINE_COMMENT');",
  "/** Throws `E_IN_DOC_COMMENT` as 'E_IN_DOC_COMMENT'. */",
  "assertOptionalFunctionPort(port, 'E_HELPER_ARGUMENT');",
  "throw GraphModelMigrationNotice.fatal('E_STATIC_FACTORY');",
  "const reason = sealed ? 'E_CONDITIONAL_ONE' : 'E_CONDITIONAL_OTHER';",
  "type ObstructionCode = 'E_STRING_LITERAL_TYPE' | 'NOT_AN_E_CODE';",
  "logger.warn('m', { code: 'E_LOG_EVENT' });",
  "(error.code === 'E_LOGGER_CHOICE' ? auditLogger : logger).warn('m');",
  "if (error.code === 'E_COMPARED') { retry(); }",
  "const table = { 'E_QUOTED_KEY': 1 };",
  'const tagged = `E_TEMPLATE_TOKEN`;',
  "const shaped = 'E_lower_case';",
].join('\n');

describe('the pinned census', () => {
  it('counts every E_ string token outside comments and logger-call arguments, whatever form carries it', () => {
    expect(census(CENSUS_FORMS).pinnedValues()).toEqual([
      'E_COMPARED', 'E_CONDITIONAL_ONE', 'E_CONDITIONAL_OTHER', 'E_HELPER_ARGUMENT', 'E_LOGGER_CHOICE', 'E_QUOTED_KEY',
      'E_STATIC_FACTORY', 'E_STRING_LITERAL_TYPE', 'E_TEMPLATE_TOKEN',
    ]);
  });

  it('changes when a missed form adds a value, so the pin refuses it', () => {
    const before = census('const unrelated = 1;');

    expect(census(CENSUS_FORMS).violations(policy([], before.pinnedValues()))).toContain(
      'value E_STATIC_FACTORY is in src/ but not pinned; codes keep their values (#265)',
    );
  });
});

describe('ErrorCodeSourceScan', () => {
  it('finds code literals passed to error constructions, error factories and error super calls, code properties, and declared E_ values', () => {
    const scan = ErrorCodeSourceScan.of('src/throws.ts', THROWS);

    expect(scan.literals.map(({ line, code }) => `${String(line)} ${code}`)).toEqual([
      '1 E_NO_PATH', '2 E_STRAND_CORRUPT', '3 E_A_B', '3 E_IN_CONTEXT', '4 FOO_ERROR', '6 INVALID_TYPE', '11 E_CHART_OPTIONS',
      '14 E_TRIE_STORE_MISSING', '16 E_CONE_CONTENDED', '17 CAPACITY_EXCEEDED', '18 E_REGISTERED', '19 E_BAZ_DEFAULT', '20 E_ONE_WAY', '20 E_OTHER_WAY',
    ]);
    expect(scan.literals[0]?.where()).toBe('src/throws.ts:1');
    expect(scan.constants).toEqual([]);
  });

  it('finds static codes, readonly or not, of error classes and family code classes only', () => {
    const scan = ErrorCodeSourceScan.of('src/owners.ts', OWNERS);

    expect(scan.constants.map(({ owner, name, code }) => `${owner}.${name}=${code}`)).toEqual([
      'StrandError.E_STRAND_CORRUPT=E_STRAND_CORRUPT', 'RuntimeOpenErrorCodes.E_RUNTIME_OPEN=E_RUNTIME_OPEN',
      'BarError.E_MUTABLE=E_MUTABLE', 'BarError.=E_COMPUTED',
    ]);
    expect(scan.literals.map(({ line, code }) => `${String(line)} ${code}`)).toEqual(['3 E_NOT_OWNED', '4 E_INSTANCE']);
  });

  it('unwraps parenthesized arguments when scanning error literals', () => {
    const scan = ErrorCodeSourceScan.of('src/paren.ts', "throw new FooError('m', ('E_PAREN'));");
    expect(scan.literals.map(({ code }) => code)).toEqual(['E_PAREN']);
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
    expect(ErrorCodePolicy.parse(pending, pinned)).toEqual(new ErrorCodePolicyRefusal(reason));
  });
});

describe('ErrorCodeCensus', () => {
  const sources = [THROWS, OWNERS] as const;
  const literal = [
    'CAPACITY_EXCEEDED', 'E_A_B', 'E_BAZ_DEFAULT', 'E_CHART_OPTIONS', 'E_CONE_CONTENDED', 'E_INSTANCE', 'E_IN_CONTEXT', 'E_NOT_OWNED', 'E_NO_PATH', 'E_ONE_WAY', 'E_OTHER_WAY',
    'E_REGISTERED', 'E_STRAND_CORRUPT', 'E_TRIE_STORE_MISSING', 'FOO_ERROR', 'INVALID_TYPE',
  ];
  const pinned = [
    'E_ANONYMOUS_CLASS', 'E_A_B', 'E_BAZ_DEFAULT', 'E_CHART_OPTIONS', 'E_COMPARED', 'E_COMPUTED', 'E_CONE_CONTENDED', 'E_INSTANCE', 'E_IN_CONTEXT',
    'E_MUTABLE', 'E_NOT_OWNED', 'E_NO_PATH', 'E_ONE_WAY', 'E_OTHER_WAY', 'E_REGISTERED', 'E_RUNTIME_OPEN', 'E_STRAND_CORRUPT', 'E_TRIE_STORE_MISSING',
  ];

  it('lists literal codes and the E_ census in code-unit order', () => {
    expect(census(...sources).literalCodes()).toEqual(literal);
    expect(census(...sources).pinnedValues()).toEqual(pinned);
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
      'CAPACITY_EXCEEDED\t?', 'E_A_B\tWarpError', 'E_BAZ_DEFAULT\tBazError', 'E_CHART_OPTIONS\tchartError', 'E_CONE_CONTENDED\t?', 'E_HELPER_CODE\t?',
      'E_IN_CONTEXT\tWarpError', 'E_NAMESPACED\t?', 'E_NOT_AN_ERROR_CLASS\t?', 'E_NO_PATH\tQueryError,WarpError', 'E_ONE_WAY\tWarpError', 'E_OTHER_WAY\tWarpError', 'E_REGISTERED\t?',
      'E_STRAND_CORRUPT\tStrandError', 'E_TOP_LEVEL\t?', 'E_TRIE_STORE_MISSING\t?', 'FOO_ERROR\tFooError', 'INVALID_TYPE\tWriterIdError',
    ]);
  });

  it('passes when every literal is pending without an owner and every value is pinned', () => {
    expect(census(THROWS).violations(policy(census(THROWS).literalCodes(), census(THROWS).pinnedValues()))).toEqual([]);
  });

  it('names each literal that is not pending, with the owner constant to use when one exists', () => {
    const pending = literal.filter((code) => code !== 'E_NO_PATH' && code !== 'E_STRAND_CORRUPT');

    expect(census(...sources).violations(policy(pending, pinned))).toEqual([
      'src/f0.ts:1: code E_NO_PATH is a literal and has no owner constant; add one on its error class or family code class',
      'src/f0.ts:2: code E_STRAND_CORRUPT is a literal; use StrandError.E_STRAND_CORRUPT',
    ]);
  });

  it('makes the pending list shrink: a code with no literal site, or with an owner, must leave it', () => {
    const adopted = census("throw new StrandError('c', { code: StrandError.E_STRAND_CORRUPT });", OWNER_CLASSES);
    const stillLiteral = census("throw new StrandError('c', { code: 'E_STRAND_CORRUPT' });", OWNER_CLASSES);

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
    expect(census(OWNER_CLASSES).violations(policy([], ['E_RUNTIME_OPEN', 'E_GONE']))).toEqual([
      'value E_STRAND_CORRUPT is in src/ but not pinned; codes keep their values (#265)',
      'pinned value E_GONE is no longer in src/; retire it on purpose in the retirement list',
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
  // and the E_ census of src/ tokens equals the values pinned at the base commit.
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
      'value E_NEW_CODE is in src/ but not pinned; codes keep their values (#265)\n',
      'pinned value E_GONE is no longer in src/; retire it on purpose in the retirement list\n',
    ].join('')));
  });

  it('exits 1 with the reason when a list does not parse', () => {
    const root = repository('', 'lower_case\n', '');

    expect(runErrorCodeCheck(root, [])).toEqual(new ErrorCodeCheckResult(1, '', 'pending list: line "lower_case" is not a new error code\n'));
  });

  it.each([
    ['a passing check', 'E_LISTED\n', [], 0, PASSED_OUTPUT, ''],
    ['a failing check', '', [], 1, '', LITERAL_VIOLATION],
  ])('runCheckCommand writes %s to the process and sets its exit code', (_name, listedCodes, argv, exitCode, stdout, stderr) => {
    const host = new RecordingProcess();

    runCheckCommand(host, repository("throw new WarpError('m', 'E_LISTED');\n", listedCodes, 'E_LISTED\n'), argv);

    expect(host.record()).toEqual({ exitCode, stdout, stderr });
  });

  // Evidence for the entry file itself, run as a process: it passes the real process to runCheckCommand.
  it.each([
    ['a passing check', "throw new WarpError('m', 'E_LISTED');\n", 'E_LISTED\n', [], 0, PASSED_OUTPUT, ''],
    ['a printed list', "throw new WarpError('m', 'E_LISTED');\n", 'E_LISTED\n', ['throwers'], 0, 'E_LISTED\tWarpError\n', ''],
    ['a failing check', "throw new WarpError('m', 'E_LISTED');\n", '', [], 1, '', LITERAL_VIOLATION],
  ])('runs check-error-codes.ts on %s', (_name, source, listedCodes, argv, status, stdout, stderr) => {
    const root = repository(source, listedCodes, 'E_LISTED\n');
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ENTRY, ...argv], { cwd: root, encoding: 'utf8' });

    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ status, stdout, stderr });
  });
});
