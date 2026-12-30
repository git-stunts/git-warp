import { describe, expect, it } from 'vitest';
import { findJsDocTypeHits } from '../../../../scripts/type-policy/JsDocTypeScanner.ts';

/** The hits of one source text, as `line rule`. */
function hits(...lines: readonly string[]): string[] {
  return findJsDocTypeHits('fixture.ts', lines.join('\n')).map(({ line, rule }) => `${line} ${rule}`);
}

describe('findJsDocTypeHits', () => {
  it('ignores descriptions and quoted literals that mention wildcard types', () => {
    expect(hits(
      '/**',
      ' * Matches globs such as <*> or {[key]: *}.',
      ' * @param {string} pattern Glob like `Record<string, *>` or <refs/*>',
      " * @param {'}' | string} brace a quoted brace, then {any} in prose",
      " * @returns {'any' | '*'} never {any} in prose",
      ' */',
      'export const f = (pattern: string): string => pattern;',
    )).toEqual([]);
  });

  it('ignores strings, regular expressions and comments that are not doc comments', () => {
    expect(hits(
      "export const doc = '/** @param {any} value */';",
      '// @type {*}',
      '/*',
      ' * @type {any}',
      ' */',
      'export const re = /[/]** @type {any} /;',
    )).toEqual([]);
  });

  it.each([
    ['any', 'jsdocAny'],
    ['any[]', 'jsdocAny'],
    ["'}' | any", 'jsdocAny'],
    ['{ a: { b: string }, c: any }', 'jsdocAny'],
    ['*', 'jsdocBareStar'],
    [' * ', 'jsdocBareStar'],
    ['...*', 'jsdocBareStar'],
    ['*=', 'jsdocBareStar'],
    ['?*', 'jsdocBareStar'],
    ['!*', 'jsdocBareStar'],
    ['(*)', 'jsdocBareStar'],
    ['Record<string, *>', 'jsdocEmbeddedStar'],
    ['Object.<string, *>', 'jsdocEmbeddedStar'],
    ['{[key: string]: *}', 'jsdocEmbeddedStar'],
    ['?Array<*>', 'jsdocEmbeddedStar'],
    ['function(string): *', 'jsdocEmbeddedStar'],
  ])('reports the type {%s} as %s', (type, rule) => {
    expect(hits(`/** @param {${type}} value text */`, 'export const x = 1;')).toEqual([`1 ${rule}`]);
  });

  it.each(['type', 'param', 'returns', 'return', 'property', 'prop', 'typedef', 'callback', 'template'])(
    'reads the type of @%s', (tag) => {
      expect(hits('/**', ` * @${tag} {any} T`, ' */', 'export const x = 1;')).toEqual(['2 jsdocAny']);
    },
  );

  it('reports the line of each token in a type that spans lines, once for each line and rule', () => {
    expect(hits(
      '/**',
      ' * @param {Record<',
      ' *   string,',
      ' *   any | any',
      ' * >} value',
      ' * @returns {*}',
      ' */',
      'export function g(value: object): void {}',
    )).toEqual(['4 jsdocAny', '6 jsdocBareStar']);
  });

  it('reads doc comments that attach to no declaration', () => {
    expect(hits(
      'export function g(): number {',
      '  /** @type {any} */',
      '  return 1; /** @type {*} */',
      '}',
      '/** @typedef {any} Last */',
    )).toEqual(['2 jsdocAny', '3 jsdocBareStar', '5 jsdocAny']);
  });

  it('still reports a type whose closing brace is missing', () => {
    expect(hits('/** @type {any */', 'export const x = 1;')).toEqual(['1 jsdocAny']);
  });
});
