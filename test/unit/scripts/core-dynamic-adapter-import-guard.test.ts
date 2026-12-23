import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import NoDynamicAdapterImportRule from '../../../scripts/NoDynamicAdapterImportRule.ts';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const RULE = 'git-warp/no-dynamic-adapter-import';

// Real files of each layer. lintText lints the fixture source as if it were
// that file, so the repository config decides which rules apply.
const DOMAIN_PATH = 'src/domain/errors/index.ts';
const PORT_PATH = 'src/ports/ClockPort.ts';
const APPLICATION_PATH = 'src/application/openWarp.ts';
const ROARING_PATH = 'src/domain/utils/roaring.ts';

// Oracle: each source loads an adapter from core code, so lint must report it.
const REJECTED = Object.freeze([
  { form: 'an adapter import from the domain', path: DOMAIN_PATH,
    source: "await import('../../infrastructure/adapters/HostClockAdapter.ts');\n" },
  { form: 'a codec import from the domain', path: DOMAIN_PATH,
    source: "await import('../../infrastructure/codecs/CborCodec.ts');\n" },
  { form: 'a template-literal import from the domain', path: DOMAIN_PATH,
    source: 'await import(`../../infrastructure/adapters/HostClockAdapter.ts`);\n' },
  { form: 'an adapter import from a port', path: PORT_PATH,
    source: "await import('../infrastructure/adapters/HostClockAdapter.ts');\n" },
]);

// Oracle: none of these names an adapter from core; the application layer composes adapters.
const ACCEPTED = Object.freeze([
  { form: 'a domain import from the domain', path: DOMAIN_PATH, source: "await import('./WarpError.ts');\n" },
  { form: 'a domain import from a port', path: PORT_PATH, source: "await import('../domain/errors/WarpError.ts');\n" },
  { form: 'an import whose path is computed', path: DOMAIN_PATH, source: "const path = './WarpError.ts';\nawait import(path);\n" },
  { form: 'an adapter import from the application layer', path: APPLICATION_PATH,
    source: "await import('../infrastructure/adapters/HostClockAdapter.ts');\n" },
]);

// One ESLint instance for the file: each new instance loads the repository
// config and builds a typed program again.
const eslint = new ESLint({ cwd: repoRoot });

async function lint(path: string, source: string): Promise<ESLint.LintResult> {
  const [result] = await eslint.lintText(source, { filePath: path });
  if (result === undefined) { throw new Error(`lint ignored ${path}`); }
  return result;
}

function adapterImportHits(result: ESLint.LintResult): string[] {
  return result.messages
    .filter(({ ruleId, fatal }) => ruleId === RULE || fatal === true)
    .map(({ message }) => message);
}

describe('core dynamic adapter import guard (#1270)', () => {
  it.each(REJECTED)('rejects $form', async ({ path, source }) => {
    expect(adapterImportHits(await lint(path, source)))
      .toEqual([expect.stringContaining('must not import adapters dynamically')]);
  });

  it.each(ACCEPTED)('accepts $form', async ({ path, source }) => {
    expect(adapterImportHits(await lint(path, source))).toEqual([]);
  });

  it('reports the import itself, whatever file or config holds the rule', () => {
    const config: Linter.Config = {
      languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
      plugins: { 'git-warp': { rules: { 'no-dynamic-adapter-import': NoDynamicAdapterImportRule } } },
      rules: { [RULE]: 'error' },
    };
    const linesOf = (source: string): number[] =>
      new Linter({ configType: 'flat' }).verify(source, config).map(({ line }) => line);

    expect(REJECTED.map(({ source }) => linesOf(`\n${source}`))).toEqual(REJECTED.map(() => [2]));
    expect(linesOf("await import('./WarpError.ts');\nconst path = './a.ts';\nawait import(path);\nawait import(`./${path}`);\nawait import(42);\n")).toEqual([]);
  });

  it('suppresses only the roaring loader, inline, until #171 removes it', async () => {
    const result = await lint(ROARING_PATH, readFileSync(join(repoRoot, ROARING_PATH), 'utf8'));

    expect(adapterImportHits(result)).toEqual([]);
    const suppressions = result.suppressedMessages.filter(({ ruleId }) => ruleId === RULE);
    expect(suppressions.flatMap(({ suppressions: reasons }) => reasons.map(({ justification }) => justification)))
      .toEqual([expect.stringContaining('git-stunts/git-warp#171')]);
  });
});
