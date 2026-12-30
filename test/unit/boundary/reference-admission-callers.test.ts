/**
 * #1313 tripwire: no owned-reference admission is implied. Four rules hold
 * over every module under `src/`:
 *
 * 1. Each call of a reduction entry passes a policy. The parameter is
 *    optional, and an absent policy is a closed one, so an omission refuses
 *    history that its host admits. This test finds the omission.
 * 2. Only the entry points in `PRODUCTION_POLICY_USERS` name the production
 *    policy: the host default, and the entry points that have no host.
 * 3. A module that applies a patch op to state asks the policy. The op
 *    classes and their effects are the op semantics: they never read the gate
 *    (#819, F-8), and an entry admits the patch before it calls them.
 * 4. A module that constructs a patch builder or a writer gives it a gate, so
 *    a host refuses a write before it publishes it (#1643).
 *
 * The rules follow a renamed import, a namespace import, and an entry or a
 * `mutate` that is used as a value. They read one module at a time, so they do
 * not see these forms: an entry that another module exports under a new name,
 * a computed member name, a policy variable that holds `undefined`, and what
 * `options` holds when a call spreads it. To follow them needs the type
 * checker over the whole program. Each of them ends in a refusal, not in an
 * admission, because an absent policy is a closed one.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve('.');
const POLICY = 'src/domain/services/ReferenceAdmissionPolicy.ts';
const PRODUCTION_POLICY = 'ReferenceAdmissionPolicy.CURRENT';
const PRODUCTION_GATE = 'OwnedReferenceActivation.CURRENT';
const RESOLVER = 'ReferenceAdmissionPolicy.orClosed';
const OP_APPLICATION = 'mutate';
/** The op classes, their effects and the strategy registry: op semantics, which an entry calls after admission. */
const OP_SEMANTICS: readonly string[] = ['src/domain/types/ops/', 'src/domain/services/ReferenceAttachStrategy.ts'];

const PRODUCTION_POLICY_USERS: readonly string[] = [
  'src/application/WarpWriteComposition.ts',
  'src/application/provenance/BtrOperations.ts',
  'src/domain/RuntimeHost.ts',
  'src/domain/continuum/GitWarpBraidHologram.ts',
  'src/domain/continuum/GitWarpSuffixTransformHologram.ts',
  'src/domain/continuum/GitWarpTickHologram.ts',
  'src/infrastructure/adapters/GitCasRepositoryAdapter.ts',
  'src/infrastructure/adapters/GitCheckpointRebuild.ts',
];

/** Entries that take the policy as an argument, and its position. */
const POSITIONAL: Readonly<Record<string, number>> = {
  applyPatchOp: 3, applyFast: 3, applyWithDiff: 3, applyWithReceipt: 3, 'JoinReducer.join': 4,
  applyFastInSession: 3, applyWithDiffInSession: 3, applyWithReceiptInSession: 3,
  loadCheckpoint: 3, applySyncResponse: 3, snapshotToMaterializeResult: 1,
  'ProvenancePayload.replay': 1, 'new ContentReadProjection': 1,
};

/** Entries that take the policy as the `admission` field of an options argument, and the position of that argument. */
const IN_OPTIONS: Readonly<Record<string, number>> = {
  reducePatches: 2, reducePatchesInSession: 2, applyLivenessInSession: 2,
  materializeIncremental: 0, reduceSessionBackedState: 0, reduceMaterializePatches: 2, 'MaterializePatchStreamReducer.reduce': 0,
  'new TemporalQuery': 0, 'new MaterializeController': 0, 'new PatchJournalEntityAdmissionInventory': 0,
  'new ConeLaneBasis': 0, 'ConeLaneBasis.ofLane': 0, 'ConeLaneBasis.ofStrandBase': 0, 'ConeLaneBasis.ofStrand': 0,
  'new ConeIngest': 0, 'new ConeFoldSession': 0, 'new CurrentObservationAcquirer': 0, 'new CapturedWorldlineAcquirer': 0,
  'new FrontierDerivationService': 0, 'new HistoricalConeReadExecutor': 0,
};

/** Constructors that write under the gate of their `referenceActivation` option. */
const WRITERS: readonly string[] = ['new PatchBuilder', 'new Writer.Writer'];

type Call = ts.CallExpression | ts.NewExpression;

/** What the module's local names stand for in the modules that it imports them from. */
type Imports = { readonly names: ReadonlyMap<string, string>; readonly namespaces: ReadonlyMap<string, string> };

/** What one module does that the tripwire cares about. */
type ModuleFacts = {
  readonly path: string;
  readonly accesses: ReadonlySet<string>;
  /** Each member name that the module reads: `a.name`, `a['name']` or `const { name } = a`. */
  readonly members: ReadonlySet<string>;
  /** Names of the entries that the module calls, with and without a policy. */
  readonly entries: ReadonlySet<string>;
  readonly withoutPolicy: readonly string[];
  /** Whether the module constructs a writer, and whether it gives one a gate. */
  readonly constructsWriter: boolean;
  readonly namesGate: boolean;
};

/** Exported names that other modules use for something else (a path function, a CBOR writer); each carries the name of its module. */
const AMBIGUOUS: readonly string[] = ['join', 'Writer'];

function exportedName(name: string, moduleName: string): string {
  return AMBIGUOUS.includes(name) ? `${moduleName}.${name}` : name;
}

function importsOf(source: ts.SourceFile): Imports {
  const names = new Map<string, string>();
  const namespaces = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) { continue; }
    const moduleName = basename(statement.moduleSpecifier.text, '.ts');
    const clause = statement.importClause;
    if (clause?.name !== undefined) { names.set(clause.name.text, moduleName); }
    const bindings = clause?.namedBindings;
    if (bindings === undefined) { continue; }
    if (ts.isNamespaceImport(bindings)) {
      namespaces.set(bindings.name.text, moduleName);
      continue;
    }
    for (const element of bindings.elements) {
      names.set(element.name.text, exportedName((element.propertyName ?? element.name).text, moduleName));
    }
  }
  return { names, namespaces };
}

/** The name that the exporting module gives `expression`: `reducePatches`, `ConeLaneBasis.ofLane` or `ProvenancePayload.replay`. */
function canonicalName(expression: ts.Expression, imports: Imports): string | null {
  if (ts.isIdentifier(expression)) { return imports.names.get(expression.text) ?? expression.text; }
  if (!ts.isPropertyAccessExpression(expression)) { return null; }
  const member = expression.name.text;
  // The only `replay` method in src is the one of a provenance payload.
  if (member === 'replay') { return 'ProvenancePayload.replay'; }
  if (!ts.isIdentifier(expression.expression)) { return null; }
  const owner = expression.expression.text;
  const namespace = imports.namespaces.get(owner);
  return namespace === undefined ? `${imports.names.get(owner) ?? owner}.${member}` : exportedName(member, namespace);
}

function entryName(call: Call, imports: Imports): string | null {
  const name = canonicalName(call.expression, imports);
  return name !== null && ts.isNewExpression(call) ? `new ${name}` : name;
}

function isEntry(name: string): boolean {
  return Object.hasOwn(POSITIONAL, name) || Object.hasOwn(IN_OPTIONS, name);
}

/** Whether `node` is an imported entry that is named but not called, as in `const reduce = reducePatches`: its calls cannot be checked. */
function isEntryValue(node: ts.Identifier, imports: Imports): boolean {
  const name = imports.names.get(node.text);
  if (name === undefined || !isEntry(name)) { return false; }
  const { parent } = node;
  const called = ts.isCallExpression(parent) && parent.expression === node;
  const memberOrKey = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node;
  return !called && !memberOrKey && !ts.isImportSpecifier(parent) && !ts.isExportSpecifier(parent) && !ts.isTypeQueryNode(parent);
}

/** The object literal that the module assigns to the constant `name`, when it has one. */
function literalOf(source: ts.SourceFile, name: string): ts.ObjectLiteralExpression | null {
  let found: ts.ObjectLiteralExpression | null = null;
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name
      && node.initializer !== undefined && ts.isObjectLiteralExpression(node.initializer)) {
      found = node.initializer;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

/** Whether `expression` gives nothing: `undefined`, `null` or `void 0`. */
function isAbsent(expression: ts.Expression): boolean {
  return (ts.isIdentifier(expression) && expression.text === 'undefined')
    || expression.kind === ts.SyntaxKind.NullKeyword || ts.isVoidExpression(expression);
}

function givesProperty(property: ts.ObjectLiteralElementLike, name: string, source: ts.SourceFile): boolean {
  return property.name?.getText(source) === name
    && !(ts.isPropertyAssignment(property) && isAbsent(property.initializer));
}

/** Whether `property` is the policy: an `admission` field, a spread that names one, or a spread of the caller's own options. */
function handsOverPolicy(property: ts.ObjectLiteralElementLike, source: ts.SourceFile): boolean {
  if (ts.isSpreadAssignment(property)) {
    const text = property.expression.getText(source);
    return text.includes('admission') || text === 'options' || text === 'portsOf(options)';
  }
  return givesProperty(property, 'admission', source);
}

/** Whether `name` is a parameter of a function around `call`, such as an injected `loadCheckpoint` callback. */
function isParameter(call: Call, name: string): boolean {
  return ts.findAncestor(call, (node) => ts.isFunctionLike(node)
    && node.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === name)) !== undefined;
}

function passesPolicy(call: Call, name: string, source: ts.SourceFile): boolean {
  const args = call.arguments ?? [];
  const position = POSITIONAL[name];
  if (position !== undefined) {
    const policy = args[position];
    return policy !== undefined && !isAbsent(policy);
  }
  const options = args[IN_OPTIONS[name] ?? 0];
  if (options === undefined) { return false; }
  const literal = ts.isIdentifier(options) ? literalOf(source, options.text) : options;
  return literal !== null && ts.isObjectLiteralExpression(literal)
    && literal.properties.some((property) => handsOverPolicy(property, source));
}

/** The member name that `node` reads, when it reads one by a constant name. */
function memberName(node: ts.Node, source: ts.SourceFile): string | null {
  if (ts.isPropertyAccessExpression(node)) { return node.name.text; }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) { return node.argumentExpression.text; }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) { return (node.propertyName ?? node.name).getText(source); }
  return null;
}

/** Reads code only: a comment that names a policy member is not a use of it. */
function factsOf(path: string, text: string): ModuleFacts {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imports = importsOf(source);
  const accesses = new Set<string>();
  const members = new Set<string>();
  const entries = new Set<string>();
  const withoutPolicy: string[] = [];
  let constructsWriter = false;
  let namesGate = false;
  function report(node: ts.Node, finding: string): void {
    withoutPolicy.push(`${path}:${String(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)} ${finding}`);
  }
  function visitCall(call: Call): void {
    const name = entryName(call, imports);
    if (name === null) { return; }
    if (WRITERS.includes(name)) { constructsWriter = true; }
    if (!isEntry(name) || isParameter(call, name)) { return; }
    entries.add(name);
    if (!passesPolicy(call, name, source)) { report(call, name); }
  }
  function visit(node: ts.Node): void {
    const member = memberName(node, source);
    if (member !== null) { members.add(member); }
    const access = ts.isPropertyAccessExpression(node) ? canonicalName(node, imports) : null;
    if (access !== null) { accesses.add(access); }
    if (ts.isObjectLiteralElementLike(node) && givesProperty(node, 'referenceActivation', source)) { namesGate = true; }
    if (ts.isIdentifier(node) && isEntryValue(node, imports)) { report(node, `${node.text} as a value`); }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) { visitCall(node); }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { path, accesses, members, entries, withoutPolicy, constructsWriter, namesGate };
}

function sourceFilesUnder(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) { return sourceFilesUnder(entryPath); }
    return entry.isFile() && entry.name.endsWith('.ts') ? [entryPath] : [];
  });
}

function appliesOpsWithoutPolicy(facts: ModuleFacts): boolean {
  const opSemantics = OP_SEMANTICS.some((prefix) => facts.path.startsWith(prefix));
  return facts.members.has(OP_APPLICATION) && !opSemantics && !facts.accesses.has(RESOLVER);
}

describe('no owned-reference admission is implied in src (#1313)', () => {
  const modules = sourceFilesUnder(resolve(ROOT, 'src'))
    .map((absolute) => factsOf(relative(ROOT, absolute).split(sep).join('/'), readFileSync(absolute, 'utf8')));

  it('each call of a reduction entry passes a policy', () => {
    expect(modules.flatMap((module) => module.withoutPolicy)).toEqual([]);
  });

  it('each listed entry is called in src, so the list has no stale name', () => {
    const called = new Set(modules.flatMap((module) => [...module.entries]));
    // Production opens a strand cone with the constructor, and applies one patch with the named apply functions.
    const onlyInTests = ['JoinReducer.join', 'ConeLaneBasis.ofStrand'];
    expect([...Object.keys(POSITIONAL), ...Object.keys(IN_OPTIONS)].filter((name) => !called.has(name)).sort()).toEqual(onlyInTests.sort());
  });

  it('only the host default and the entry points without a host name the production policy', () => {
    expect(modules.filter((module) => module.accesses.has(PRODUCTION_POLICY)).map((module) => module.path).sort())
      .toEqual([...PRODUCTION_POLICY_USERS].sort());
    expect(modules.filter((module) => module.accesses.has(PRODUCTION_GATE)).map((module) => module.path)).toEqual([POLICY]);
  });

  it('each module that applies a patch op to state asks the policy', () => {
    expect(modules.filter(appliesOpsWithoutPolicy).map((module) => module.path)).toEqual([]);
    expect(modules.filter((module) => module.members.has(OP_APPLICATION) && module.accesses.has(RESOLVER)).map((module) => module.path).sort())
      .toEqual(['src/domain/services/JoinReducer.ts', 'src/domain/services/JoinReducerSession.ts']);
  });

  it('each module that constructs a patch builder or a writer gives it a gate', () => {
    const writers = modules.filter((module) => module.constructsWriter);
    expect(writers.map((module) => module.path).sort()).toEqual([
      'src/domain/services/controllers/PatchController.ts',
      'src/domain/services/strand/StrandPatchService.ts',
      'src/domain/warp/Writer.ts',
    ]);
    expect(writers.filter((module) => !module.namesGate).map((module) => module.path)).toEqual([]);
  });
});

describe('the tripwire trips (#1313)', () => {
  const NEW_ENTRY = 'src/domain/services/NewReduction.ts';
  const REDUCER = "from './JoinReducer.ts';";
  const omissions = (text: string): readonly string[] => factsOf(NEW_ENTRY, text).withoutPolicy;

  it('on an entry call that omits the policy, in each calling form', () => {
    expect(omissions('reducePatches(patches);')).toEqual([`${NEW_ENTRY}:1 reducePatches`]);
    expect(omissions('reducePatches(patches, base, { receipts: true });')).toHaveLength(1);
    expect(omissions('applyFast(state, patch, sha);')).toHaveLength(1);
    expect(omissions('payload.replay(base);')).toHaveLength(1);
    expect(omissions('new ConeIngest({ store, feed });')).toHaveLength(1);
    expect(omissions('const shared = { store }; new ConeIngest(shared);')).toHaveLength(1);
    expect(omissions('new ConeIngest({ store, ...more });')).toHaveLength(1);
    expect(omissions('new ConeIngest(unknownOptions);')).toHaveLength(1);
  });

  it('on an entry under another name', () => {
    expect(omissions(`import { reducePatches as reduce } ${REDUCER} reduce(patches);`)).toEqual([`${NEW_ENTRY}:1 reducePatches`]);
    expect(omissions("import Ingest from './cone/ConeIngest.ts'; new Ingest({ store });")).toEqual([`${NEW_ENTRY}:1 new ConeIngest`]);
    expect(omissions(`import * as Reducer ${REDUCER} Reducer.applyFast(state, patch, sha);`)).toEqual([`${NEW_ENTRY}:1 applyFast`]);
    expect(omissions(`import * as Reducer ${REDUCER} Reducer.join(state, patch, sha);`)).toEqual([`${NEW_ENTRY}:1 JoinReducer.join`]);
    expect(omissions(`import { join } ${REDUCER} join(state, patch, sha, false);`)).toEqual([`${NEW_ENTRY}:1 JoinReducer.join`]);
  });

  it('on an entry that is used as a value, because its calls cannot be checked', () => {
    expect(omissions(`import { reducePatches } ${REDUCER} const reduce = reducePatches;`)).toEqual([`${NEW_ENTRY}:1 reducePatches as a value`]);
    expect(omissions(`import { applyFast } ${REDUCER} applyFast.call(null, state, patch, sha);`)).toHaveLength(1);
  });

  it('on a policy that is written as absent', () => {
    expect(omissions('applyFast(state, patch, sha, undefined);')).toHaveLength(1);
    expect(omissions('applyFast(state, patch, sha, null);')).toHaveLength(1);
    expect(omissions('applyFast(state, patch, sha, void 0);')).toHaveLength(1);
    expect(omissions('reducePatches(patches, base, { admission: undefined });')).toHaveLength(1);
  });

  it('but not on a call that passes it, or on another function with the name of an entry', () => {
    expect(omissions('reducePatches(patches, base, { admission });')).toEqual([]);
    expect(omissions('applyFast(state, patch, sha, host._referenceAdmission);')).toEqual([]);
    expect(omissions('const shared = { store, admission: policy }; new ConeIngest(shared);')).toEqual([]);
    expect(omissions('function start(loadCheckpoint) { return loadCheckpoint(); }')).toEqual([]);
    expect(omissions('new ConeIngest({ store, ...(admission === undefined ? {} : { admission }) });')).toEqual([]);
    expect(omissions(`import { join } ${REDUCER} join(state, patch, sha, false, admission);`)).toEqual([]);
    expect(omissions("import { join } from 'node:path'; join(root, name);")).toEqual([]);
  });

  it('on a module that applies ops and does not ask the policy', () => {
    const skipping = 'export function fold(state, op, event) { op.mutate(state, event); }';
    const asking = 'export function fold(state, op, event, policy) { ReferenceAdmissionPolicy.orClosed(policy).requireOp(op, event); op.mutate(state, event); }';
    expect(appliesOpsWithoutPolicy(factsOf(NEW_ENTRY, skipping))).toBe(true);
    expect(appliesOpsWithoutPolicy(factsOf(NEW_ENTRY, asking))).toBe(false);
    expect(appliesOpsWithoutPolicy(factsOf('src/domain/types/ops/NewOp.ts', skipping))).toBe(false);
  });

  it('on a module that applies ops through a bound, quoted or destructured `mutate`', () => {
    for (const text of ['const run = op.mutate.bind(op); run(state);', "op['mutate'](state);", 'const { mutate } = op; mutate.call(op, state);', 'const { mutate: run } = op; run.call(op, state);']) {
      expect(appliesOpsWithoutPolicy(factsOf(NEW_ENTRY, text)), text).toBe(true);
    }
  });

  it('on a writer without a gate', () => {
    const gateOf = (options: string): boolean => {
      const facts = factsOf(NEW_ENTRY, `new PatchBuilder({ ${options} });`);
      expect(facts.constructsWriter).toBe(true);
      return facts.namesGate;
    };
    expect(gateOf('writerId')).toBe(false);
    expect(gateOf('referenceActivation: undefined')).toBe(false);
    expect(gateOf('referenceActivation: gate')).toBe(true);
    expect(factsOf(NEW_ENTRY, "import { Writer } from '../warp/Writer.ts'; new Writer({ writerId });")).toMatchObject({ constructsWriter: true, namesGate: false });
    expect(factsOf(NEW_ENTRY, "import { Writer } from './CborWriter.ts'; new Writer({ size });").constructsWriter).toBe(false);
  });

  it('on the production policy in code, also under another name, and not in a comment', () => {
    const comment = factsOf(NEW_ENTRY, '/** Reads under `ReferenceAdmissionPolicy.CURRENT`. */\nexport const NAME = 1;');
    expect(comment.accesses.has(PRODUCTION_POLICY)).toBe(false);
    const renamed = factsOf(NEW_ENTRY, "import Policy from './ReferenceAdmissionPolicy.ts'; use(Policy.CURRENT);");
    expect(renamed.accesses.has(PRODUCTION_POLICY)).toBe(true);
  });
});
