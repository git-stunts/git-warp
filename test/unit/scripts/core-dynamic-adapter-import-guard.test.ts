import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const RULE = 'no-restricted-syntax';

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

// Oracle: the first two stay inside core, and the application layer composes adapters.
const ACCEPTED = Object.freeze([
  { form: 'a domain import from the domain', path: DOMAIN_PATH, source: "await import('./WarpError.ts');\n" },
  { form: 'a domain import from a port', path: PORT_PATH, source: "await import('../domain/errors/WarpError.ts');\n" },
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

function restrictedSyntax(result: ESLint.LintResult): string[] {
  return result.messages
    .filter(({ ruleId, fatal }) => ruleId === RULE || fatal === true)
    .map(({ message }) => message);
}

describe('core dynamic adapter import guard (#1270)', () => {
  it.each(REJECTED)('rejects $form', async ({ path, source }) => {
    expect(restrictedSyntax(await lint(path, source)))
      .toEqual([expect.stringContaining('must not import adapters dynamically')]);
  });

  it.each(ACCEPTED)('accepts $form', async ({ path, source }) => {
    expect(restrictedSyntax(await lint(path, source))).toEqual([]);
  });

  it('keeps the raw-error ban in ports', async () => {
    expect(restrictedSyntax(await lint(PORT_PATH, "throw new Error('raw');\n")))
      .toEqual([expect.stringContaining('Do not throw raw Errors')]);
  });

  it('suppresses only the roaring loader, inline, until #171 removes it', async () => {
    const result = await lint(ROARING_PATH, readFileSync(join(repoRoot, ROARING_PATH), 'utf8'));

    expect(restrictedSyntax(result)).toEqual([]);
    const suppressions = result.suppressedMessages.filter(({ ruleId }) => ruleId === RULE);
    expect(suppressions.flatMap(({ suppressions: reasons }) => reasons.map(({ justification }) => justification)))
      .toEqual([expect.stringContaining('git-stunts/git-warp#171')]);
  });
});
