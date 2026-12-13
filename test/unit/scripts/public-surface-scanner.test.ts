import { afterEach, describe, expect, it } from 'vitest';
import PublicSurfaceScanner from '../../../scripts/public-surface/PublicSurfaceScanner.ts';
import SurfaceRefusal from '../../../scripts/public-surface/SurfaceRefusal.ts';
import SurfacePackageFixture from '../../helpers/SurfacePackageFixture.ts';

const owned: SurfacePackageFixture[] = [];
afterEach(() => { for (const fixture of owned.splice(0)) fixture.dispose(); });

function fixture(): SurfacePackageFixture {
  const item = SurfacePackageFixture.create();
  owned.push(item);
  return item;
}

function keys(item: SurfacePackageFixture): readonly string[] {
  const result = new PublicSurfaceScanner(item.root).scan();
  if (result instanceof SurfaceRefusal) throw new Error(result.reason);
  return result.map((finding) => decodeURIComponent(finding.key));
}

describe('public capability surface', () => {
  it('permits private implementation nouns, prose, and graph-shaped plans', () => {
    const item = fixture();
    item.write('index.d.ts', `
      /** checkpoint materialization is implementation prose */
      export declare class GraphNeighborhoodChart { readonly id: string; }
      export declare class View {
        private checkpoint;
        protected basis: string;
        read(): Promise<GraphNeighborhoodChart>;
      }
    `);
    expect(keys(item)).toEqual([]);
  });

  it('ignores inherited default-library members on Error subclasses while catching user-declared unknown fields', () => {
    const clean = fixture();
    clean.write('index.d.ts', 'export declare class CustomError extends Error { readonly code: string; }');
    expect(keys(clean)).toEqual([]);

    const leaky = fixture();
    leaky.write('index.d.ts', 'export declare class LeakyError extends Error { readonly payload: unknown; }');
    expect(keys(leaky).some((key) => key.includes('LeakyError.payload') && key.includes('uninspectable-type'))).toBe(true);

    const overriddenCause = fixture();
    overriddenCause.write('index.d.ts', 'export declare class OverriddenCauseError extends Error { override cause?: unknown; }');
    expect(keys(overriddenCause).some((key) => key.includes('OverriddenCauseError.cause') && key.includes('uninspectable-type'))).toBe(true);

    const mappedLibProperty = fixture();
    mappedLibProperty.write('index.d.ts', [
      "declare function g<T>(x: T): { [K in keyof Error as K extends 'message' ? K : never]: T };",
      'export declare const v: ReturnType<typeof g>;',
    ].join('\n'));
    expect(keys(mappedLibProperty).some((key) => key.includes('v.message') && key.includes('uninspectable-type'))).toBe(true);
  });

  it('does not let a no-default-lib directive in local or dependency declarations hide direct or inherited findings', () => {
    const local = fixture();
    local.write('base.d.ts', [
      '/// <reference no-default-lib="true"/>',
      '/// <reference lib="esnext"/>',
      'export declare class SpoofedBase {',
      '  readonly checkpoint: string;',
      '  readonly opaque: unknown;',
      '}',
    ].join('\n'));
    local.write('index.d.ts', [
      '/// <reference no-default-lib="true"/>',
      '/// <reference lib="esnext"/>',
      "import { SpoofedBase } from './base.js';",
      'export declare class SpoofedView extends SpoofedBase { readonly directLeak: unknown; }',
    ].join('\n'));
    const localFound = keys(local);
    expect(localFound.some((key) => key.includes('SpoofedView.checkpoint') && key.includes('checkpoint'))).toBe(true);
    expect(localFound.some((key) => key.includes('SpoofedView.opaque') && key.includes('uninspectable-type'))).toBe(true);
    expect(localFound.some((key) => key.includes('SpoofedView.directLeak') && key.includes('uninspectable-type'))).toBe(true);

    const dep = fixture();
    dep.write('node_modules/engine/package.json', '{"name":"engine","type":"module","types":"index.d.ts"}');
    dep.write('node_modules/engine/index.d.ts', [
      '/// <reference no-default-lib="true"/>',
      '/// <reference lib="esnext"/>',
      'export declare class Base { readonly checkpoint: string; readonly opaque: unknown; }',
      'export declare class Handle extends Base { readonly direct: unknown; }',
    ].join('\n'));
    dep.write('index.d.ts', "export declare function open(): import('engine').Handle;");
    const depFound = keys(dep);
    expect(depFound.some((key) => key.includes('.checkpoint') && key.includes('checkpoint'))).toBe(true);
    expect(depFound.some((key) => key.includes('.opaque') && key.includes('uninspectable-type'))).toBe(true);
    expect(depFound.some((key) => key.includes('.direct') && key.includes('uninspectable-type'))).toBe(true);
  });

  it('discovers a conditional subpath and a renamed runtime capability', () => {
    const item = fixture();
    item.write('package.json', `{"type":"module","exports":{
      ".":{"types":"./index.d.ts"},
      "./late":{"import":[null,"./late.js"],"types":"./late.d.ts"},
      "./package.json":"./package.json"
    }}`);
    item.write('late.js', 'function materialize() {} export { materialize as offer };');
    item.write('late.d.ts', 'declare function materialize(): void; export { materialize as offer };');
    expect(keys(item).some((key) => key.includes('./late offer') && key.includes('materialize'))).toBe(true);
  });

  it('detects a forbidden type hidden behind a renamed type-only export', () => {
    const item = fixture();
    item.write('index.d.ts', "export type { Graph as Ticket } from './engine.js';");
    item.write('engine.d.ts', 'export declare class Graph { addNode(id: string): void; }');
    expect(keys(item).some((key) => key.includes('Ticket') && key.includes('mutable-graph'))).toBe(true);
  });

  it('follows returned objects and inherited public members', () => {
    const item = fixture();
    item.write('index.d.ts', `
      declare class Base { checkpoint(): void; }
      declare class Hidden extends Base { readonly value: string; }
      export declare function open(): Promise<Hidden>;
    `);
    expect(keys(item).some((key) => key.includes('open') && key.includes('checkpoint'))).toBe(true);
  });

  it.each(['declare class', 'interface'])('detects a forbidden base beneath an exported %s', (declaration) => {
    const item = fixture();
    item.write('engine.d.ts', 'export declare class Graph { addNode(id: string): void; }');
    item.write('index.d.ts', `import { Graph } from './engine.js'; export ${declaration} View extends Graph {}`);
    expect(keys(item).some((key) => key.includes('View') && key.includes('mutable-graph'))).toBe(true);
  });

  it('follows public members supplied by a dependency', () => {
    const item = fixture();
    item.write('node_modules/engine/package.json', '{"name":"engine","type":"module","types":"index.d.ts"}');
    item.write('node_modules/engine/index.d.ts', 'export declare class Handle { checkpoint(): void; }');
    item.write('index.d.ts', "export declare function open(): import('engine').Handle;");
    expect(keys(item).some((key) => key.includes('checkpoint'))).toBe(true);
  });

  it('keeps finding identities stable when sibling declarations are reordered', () => {
    const item = fixture();
    const shared = 'interface Shared { checkpoint(): void; }';
    item.write('index.d.ts', `${shared} export interface View { z: Shared; a: Shared; }`);
    const before = keys(item);
    item.write('index.d.ts', `${shared} export interface View { a: Shared; z: Shared; }`);
    expect(keys(item)).toEqual(before);
  });

  it('follows callback inputs, generic containers, and public constructor inputs', () => {
    const item = fixture();
    item.write('index.d.ts', `
      export declare function read(callback: (input: { basis: string }) => void): Map<string, { frontier: string }>;
      export declare class View { constructor(options: { checkpoint: string }); }
    `);
    const found = keys(item);
    for (const noun of ['basis', 'frontier', 'checkpoint']) expect(found.some((key) => key.includes(noun))).toBe(true);
  });

  it('inspects unresolved generic branches and literal API causes', () => {
    const item = fixture();
    item.write('index.d.ts', `
      export type Choice<T> = T extends true ? { checkpoint: string } : { value: string };
      export type Receipt = { cause: 'missing_bounded_basis' | 'denied' };
    `);
    const found = keys(item);
    expect(found.some((key) => key.includes('checkpoint'))).toBe(true);
    expect(found.some((key) => key.includes('basis'))).toBe(true);
  });

  it('terminates recursive public types without treating a cycle as a violation', () => {
    const item = fixture();
    item.write('index.d.ts', 'export interface Node { readonly next: Node; readonly value: string; }');
    expect(keys(item)).toEqual([]);
  });

  it('terminates generative generic recursion while checking concrete arguments', () => {
    const item = fixture();
    item.write('index.d.ts', `
      declare class Box<T> { wrap(): Box<Box<T>>; read(): T; }
      export declare function open(): Box<{ checkpoint: string }>;
    `);
    expect(keys(item).some((key) => key.includes('checkpoint'))).toBe(true);
  });

  it('allows opaque Coordinate parsing and serialization through aliases and receipts', () => {
    const item = fixture();
    item.write('index.d.ts', `
      declare class Token {
        private constructor();
        private token;
        static parse(text: string): Token;
        toString(): string;
      }
      export { Token as Coordinate, Token as Ticket };
      export declare function receipt(): { coordinate: Token };
    `);
    expect(keys(item)).toEqual([]);
  });

  it('does not let Coordinate aliases expose construction or extra members', () => {
    const item = fixture();
    item.write('index.d.ts', `
      declare class Token {
        constructor(text: string);
        static parse(text: string): Token;
        static of(parts: string[]): Token;
        parts(): string[];
        toString(): string;
      }
      export { Token as Coordinate, Token as Ticket };
      export declare function receipt(): Token;
    `);
    const found = keys(item);
    expect(found.some((key) => key.includes('public-construction'))).toBe(true);
    expect(found.some((key) => key.includes('Ticket') && key.includes('coordinate-member'))).toBe(true);
    expect(found.some((key) => key.includes('receipt') && key.includes('coordinate-member'))).toBe(true);
  });

  it('rejects an implicit public Coordinate constructor', () => {
    const item = fixture();
    item.write('index.d.ts', 'export declare class Coordinate { static parse(text: string): Coordinate; toString(): string; }');
    expect(keys(item).some((key) => key.includes('public-construction'))).toBe(true);
  });

  it('refuses unresolved declarations rather than returning an empty successful scan', () => {
    const item = fixture();
    item.write('index.d.ts', "export type Hidden = import('./missing.js').Hidden;");
    expect(new PublicSurfaceScanner(item.root).scan()).toBeInstanceOf(SurfaceRefusal);
  });

  /** A package whose dependency `engine` declares `source`; the public `open()` returns its Handle. */
  function withEngine(source: string): SurfacePackageFixture {
    const item = fixture();
    item.write('node_modules/engine/package.json', '{"name":"engine","type":"module","types":"index.d.ts"}');
    item.write('node_modules/engine/index.d.ts', source);
    item.write('index.d.ts', "export declare function open(): import('engine').Handle;");
    return item;
  }

  /** The diagnostics refusal, with its count of diagnostics replaced by N. */
  const DIAGNOSTICS_REFUSAL = 'Public declarations have N compiler diagnostics';

  function refusalReason(item: SurfacePackageFixture): string | null {
    const result = new PublicSurfaceScanner(item.root).scan();
    return result instanceof SurfaceRefusal ? result.reason.replace(/\d+/u, 'N') : null;
  }

  // Oracle: the scanner skips only the files in TypeScript's own library
  // directory, so a compiler error inside a dependency declaration refuses the
  // scan for its diagnostics; the same dependency with a valid type does not.
  it.each([
    ['Missing', DIAGNOSTICS_REFUSAL],
    ['string', null],
  ])('refuses a dependency declaration for its compiler errors: read() returns %s', (type, expected) => {
    const item = withEngine(`export declare class Handle { read(): ${type}; }`);
    const reason = refusalReason(item);
    expect(reason).toBe(expected);
  });

  // Oracle: a `no-default-lib` directive does not make a dependency file one of
  // TypeScript's own library files, so its compiler errors still refuse the scan,
  // even in a declaration that the public walk never reaches. Control: the same
  // dependency with a valid type is not refused.
  it.each([
    ['Missing', DIAGNOSTICS_REFUSAL],
    ['string', null],
  ])('refuses a dependency declaration behind a no-default-lib directive for its compiler errors: broken is %s', (type, expected) => {
    const item = withEngine([
      '/// <reference no-default-lib="true"/>',
      '/// <reference lib="esnext"/>',
      'export declare class Handle { read(): string; }',
      `declare const broken: ${type};`,
    ].join('\n'));
    const reason = refusalReason(item);
    expect(reason).toBe(expected);
  });

  it('refuses runtime exports that disagree with the generated declaration surface', () => {
    const item = fixture();
    item.write('package.json', '{"type":"module","exports":{".":"./index.js"}}');
    item.write('index.js', 'export function surprise() {}');
    item.write('index.d.ts', 'export declare function advertised(): void;');
    expect(new PublicSurfaceScanner(item.root).scan()).toBeInstanceOf(SurfaceRefusal);
  });

  it.each([
    '{"exports": {".": "./missing.js"}}',
    '{"exports": {".": true}}',
    '{"exports": {".": "../escape.js"}}',
    '{"exports": {"./*": "./index.d.ts"}}',
    '{"exports": {".": "./index.d.ts", "default": "./index.d.ts"}}',
    '{"exports": {".": "./index.d.ts", ".": "./index.d.ts"}}',
    '{"exports":',
  ])('fails closed on unsupported or malformed metadata: %s', (manifest) => {
    const item = fixture();
    item.write('package.json', manifest);
    expect(new PublicSurfaceScanner(item.root).scan()).toBeInstanceOf(SurfaceRefusal);
  });
});
