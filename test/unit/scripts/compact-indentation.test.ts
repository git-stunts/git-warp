import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import compactPackageIndentation, { compactIndentation } from '../../../scripts/package-payload/CompactIndentation.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('compactIndentation', () => {
  it('writes one space for each four-space level and keeps every line', () => {
    expect(compactIndentation('class A {\n    run() {\n        return 1;\n    }\n}\n'))
      .toBe('class A {\n run() {\n  return 1;\n }\n}\n');
  });

  it('keeps the spaces of a partial level and the spaces after the first token', () => {
    expect(compactIndentation('f(a,\n      b    );\n')).toBe('f(a,\n   b    );\n');
  });

  it('keeps each byte of a line that starts inside a literal', () => {
    const plain = 'const usage = `Usage:\n    --help\n        more`;\n';
    const parts = 'const text = `head\n    ${name}\n    middle ${other}\n    tail`;\n';
    const continued = "const text = 'one\\\n    two';\n";
    expect(compactIndentation(plain)).toBe(plain);
    expect(compactIndentation(parts)).toBe(parts);
    expect(compactIndentation(continued)).toBe(continued);
  });

  it.each([
    ['U+2028', "const a = 'x\u2028y';\n"],
    ['U+2029', "const a = 'x\u2029y';\n"],
    ['a lone CR', 'a();\r'],
    ['CRLF', 'a();\r\n'],
  ])('keeps a literal and compacts code after %s, which also ends a line', (_name, before) => {
    expect(compactIndentation(`${before}const t = \`Usage:\n    --help\`;\nif (a) {\n    b();\n}\n`))
      .toBe(`${before}const t = \`Usage:\n    --help\`;\nif (a) {\n b();\n}\n`);
  });

  it('compacts code inside a template expression', () => {
    expect(compactIndentation('const t = `a${f({\n    b,\n})}\n    c`;\n')).toBe('const t = `a${f({\n b,\n})}\n    c`;\n');
  });
});

it('compacts the JavaScript below a directory and leaves other files alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'compact-indentation-'));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.js'), 'if (a) {\n    b();\n}\n');
  writeFileSync(join(root, 'src/a.d.ts'), 'interface A {\n    b: string;\n}\n');
  compactPackageIndentation(root);
  expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('if (a) {\n b();\n}\n');
  expect(readFileSync(join(root, 'src/a.d.ts'), 'utf8')).toBe('interface A {\n    b: string;\n}\n');
});
