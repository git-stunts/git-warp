import { describe, expect, it } from 'vitest';
import { findDeclarationAnyViolations } from '../../../../scripts/type-policy/DeclarationAnyScanner.ts';

function violations(...lines: readonly string[]): string[] {
  return findDeclarationAnyViolations(lines.join('\n'), 'fixture.d.ts');
}

describe('findDeclarationAnyViolations', () => {
  it('ignores any in comments', () => {
    expect(violations(
      'export type SafeAlias = string; // any',
      'export type AlsoSafe = string; /* any */',
      '/**',
      ' * any inside a doc comment',
      ' * @param {any} value',
      ' */',
      '/*',
      'any in a block comment without a leading star',
      '*/',
      'export interface SafeShape { value: string; }',
      '// any at the end of the file',
    )).toEqual([]);
  });

  it('ignores any in quoted literals and member names', () => {
    expect(violations(
      "export type Mode = 'any' | \"*\";",
      'export type Glob = `any/${string}`;',
      'export interface Shape { any: string }',
    )).toEqual([]);
  });

  it('reports the line of each explicit any, once for each line', () => {
    expect(violations(
      'export type UnsafeAlias = any; // still unsafe',
      'export interface UnsafeShape { value: any; /* still unsafe */ other: any }',
      'export type Nested = Record<',
      '  string,',
      '  readonly any[]',
      '>;',
    )).toEqual([
      "fixture.d.ts:1: 'any' in type declaration",
      "fixture.d.ts:2: 'any' in type declaration",
      "fixture.d.ts:5: 'any' in type declaration",
    ]);
  });

  it('reports any after a string that looks like a comment opener', () => {
    expect(violations(
      "export type Pair = ['/*', any, '*/'];",
      "export type Url = { at: 'http://x', v: any };",
    )).toEqual([
      "fixture.d.ts:1: 'any' in type declaration",
      "fixture.d.ts:2: 'any' in type declaration",
    ]);
  });
});
