import { describe, expect, it } from 'vitest';
import { findJsDocTypeHits } from '../../../../scripts/type-policy/JsDocTypeScanner.ts';

const TAGS = ['type', 'param', 'returns', 'return', 'property', 'prop', 'typedef', 'callback', 'template'];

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
    ['a is any', 'jsdocAny'],
    ['asserts a is any', 'jsdocAny'],
    ['a is Array<*>', 'jsdocEmbeddedStar'],
  ])('reports the type {%s} as %s', (type, rule) => {
    expect(hits(`/** @param {${type}} value text */`, 'export const x = 1;')).toEqual([`1 ${rule}`]);
  });

  // The rules that this scan replaced refused a tag anywhere in a line, so each place is a case.
  it.each([
    ['alone', (tag: string) => [`/** ${tag} */`], 1],
    ['on its own line', (tag: string) => ['/**', ` * ${tag}`, ' */'], 2],
    ['on a line without a star', (tag: string) => ['/**', `   ${tag}`, ' */'], 2],
    ['after prose', (tag: string) => [`/** The value. ${tag} */`], 1],
    ['after prose on its line', (tag: string) => ['/**', ` * The value. ${tag}`, ' */'], 2],
    ['after a list mark', (tag: string) => ['/**', ` * - ${tag}`, ' */'], 2],
    ['after a link', (tag: string) => [`/** See {@link Foo} ${tag} */`], 1],
    ['after another tag', (tag: string) => [`/** @param {string} a The a. ${tag} */`], 1],
    ['before another tag', (tag: string) => [`/** ${tag} @returns {string} */`], 1],
    ['in a typedef', (tag: string) => ['/**', ' * @typedef {Object} Foo', ` * ${tag}`, ' */'], 3],
  ])('reads the type of every tag %s', (_place, comment, line) => {
    for (const tag of TAGS) {
      expect(hits(...comment(`@${tag} {any} T`), 'export const x = 1;'), tag).toEqual([`${line} jsdocAny`]);
    }
  });

  it('reads a type after the name, on the next line, and without braces, as TypeScript does', () => {
    expect(hits('/** @param value {any} */', 'export const x = 1;')).toEqual(['1 jsdocAny']);
    expect(hits('/**', ' * @type', ' * {any}', ' */', 'export const x = 1;')).toEqual(['3 jsdocAny']);
    expect(hits('/** @typedef T {any} */', 'export const x = 1;')).toEqual(['1 jsdocAny']);
    expect(hits('/** @type Array<*> */', 'export const x = 1;')).toEqual(['1 jsdocEmbeddedStar']);
    expect(hits('/** @type * */', 'export const x = 1;')).toEqual(['1 jsdocBareStar']);
  });

  it('ignores a tag in code or inside a word', () => {
    expect(hits('/** Write `@type {any}` or a@type {any}. */', 'export const x = 1;')).toEqual([]);
  });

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

  it.each([
    ['{any', ['1 jsdocAny']],
    ['{a: any}', ['1 jsdocAny']],
    ['{a: {b: string}, c: any}', ['1 jsdocAny']],
    ['{[key: string]: *}', ['1 jsdocEmbeddedStar']],
    ['{string, any}', ['1 jsdocAny']],
    ['{string, Array<*=>}', ['1 jsdocEmbeddedStar']],
    ["{don't, any}", ['1 jsdocAny']],
    ["{a: 'any'}", []],
    ['{a: string} any <*>', []],
    ['{string', []],
  ])('scans the malformed type %s up to its closing brace', (type, expected) => {
    expect(hits(`/** @type ${type} */`, 'export const x = 1;')).toEqual(expected);
  });

  // The parser recovers from the error in each of these and takes the closing brace.
  it.each([
    '(x: ...any) => string',
    '(any=|number)',
    '(...any|string)',
    '(any, string)',
    '(x: a is any) => string',
    'any.',
    '<any>',
  ])('reports the wildcard in the malformed type {%s}', (type) => {
    expect(hits(`/** @type {${type}} */`, 'export const x = 1;')).toEqual(['1 jsdocAny']);
  });

  it.each([
    '(any) => void',
    '(string, any) => void',
    'new (any) => Foo',
    '{ f(any): void }',
    '(...any) => string',
    '(any?) => void',
  ])('counts a parameter named any without a type in {%s}', (type) => {
    expect(hits(`/** @type {${type}} */`, 'export const x = 1;')).toEqual(['1 jsdocAny']);
  });

  it('reports the line of a parameter named any', () => {
    expect(hits('/**', ' * @type {(...', ' *   any) => string}', ' */', 'export const x = 1;')).toEqual(['3 jsdocAny']);
  });

  it.each([
    '(any: string) => void',
    '{ f(any: string): void }',
    '(value) => string',
    '{any: string}',
    'any is string',
    'typeof any',
    'Object.any',
    "'any'",
  ])('ignores any as a name or a string in the valid type {%s}', (type) => {
    expect(hits(`/** @type {${type}} */`, 'export const x = 1;')).toEqual([]);
  });

  it('scans a malformed type up to the last token of its comment', () => {
    expect(hits('/** @type {a:**/', 'export const x = 1;')).toEqual(['1 jsdocEmbeddedStar']);
  });

  it('does not take the star that starts a line for a type in a malformed type', () => {
    expect(hits('/**', ' * @type {a: string,', ' *   b: any}', ' */', 'export const x = 1;')).toEqual(['3 jsdocAny']);
  });
});
