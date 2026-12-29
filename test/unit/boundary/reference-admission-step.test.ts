/**
 * #1313 tripwire: owned-reference admission runs in one admission step.
 *
 * Three rules hold over every module under `src/`:
 *
 * 1. Only the admission step resolves an entry with no injected policy to the
 *    production policy. No reduction entry, controller or host names it.
 * 2. Only the admission step asks a `ReferenceAdmissionPolicy` for a decision.
 * 3. A module that applies a patch op to state runs the admission step. The
 *    op classes and their effects are the op semantics: they never read the
 *    gate (#819, F-8), and an entry admits the patch before it calls them.
 *
 * A new reduction entry that names the production policy, decides admission
 * by itself, or applies ops without the step makes this test fail.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve('.');
const SOURCE_ROOT = 'src';
const STEP = 'src/domain/services/ReferenceAdmissionStep.ts';
const POLICY = 'src/domain/services/ReferenceAdmissionPolicy.ts';

const PRODUCTION_POLICY = 'ReferenceAdmissionPolicy.CURRENT';
const STEP_FACTORY = 'ReferenceAdmissionStep.under';
const POLICY_DECISIONS: ReadonlySet<string> = new Set([
  'requirePatch', 'requireOp', 'requireState', 'patchObstruction', 'stateObstruction', 'markObstruction',
]);
const OP_APPLICATION = 'mutate';
/** The op classes, their effects and the strategy registry: op semantics, which an entry calls after admission. */
const OP_SEMANTICS: readonly string[] = ['src/domain/types/ops/', 'src/domain/services/ReferenceAttachStrategy.ts'];

/** What one module does that admission cares about. */
type ModuleFacts = {
  readonly path: string;
  /** `Owner.member` accesses, such as `ReferenceAdmissionPolicy.CURRENT`. */
  readonly accesses: ReadonlySet<string>;
  /** Names of the members the module calls, such as `requirePatch` in `policy.requirePatch(...)`. */
  readonly calls: ReadonlySet<string>;
};

function sourceFilesUnder(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) { return sourceFilesUnder(entryPath); }
    return entry.isFile() && entry.name.endsWith('.ts') ? [entryPath] : [];
  });
}

/** Reads code only: a comment that names a policy member is not a use of it. */
function factsOf(path: string, text: string): ModuleFacts {
  const accesses = new Set<string>();
  const calls = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      accesses.add(`${node.expression.text}.${node.name.text}`);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      calls.add(node.expression.name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  return { path, accesses, calls };
}

function moduleFacts(): readonly ModuleFacts[] {
  return sourceFilesUnder(resolve(ROOT, SOURCE_ROOT)).map((absolute) =>
    factsOf(relative(ROOT, absolute).split(sep).join('/'), readFileSync(absolute, 'utf8')));
}

function namesProductionPolicy(facts: ModuleFacts): boolean {
  return facts.accesses.has(PRODUCTION_POLICY);
}

function asksPolicyToDecide(facts: ModuleFacts): boolean {
  return [...facts.calls].some((name) => POLICY_DECISIONS.has(name));
}

function appliesOpsWithoutStep(facts: ModuleFacts): boolean {
  const opSemantics = OP_SEMANTICS.some((prefix) => facts.path.startsWith(prefix));
  return facts.calls.has(OP_APPLICATION) && !opSemantics && !facts.accesses.has(STEP_FACTORY);
}

function pathsWhere(facts: readonly ModuleFacts[], rule: (facts: ModuleFacts) => boolean): string[] {
  return facts.filter(rule).map((module) => module.path).sort();
}

describe('owned-reference admission runs in one admission step (#1313)', () => {
  const modules = moduleFacts();

  it('reads the source tree', () => {
    expect(modules.map((module) => module.path)).toEqual(expect.arrayContaining([STEP, POLICY]));
  });

  it('only the admission step resolves an absent policy to the production policy', () => {
    expect(pathsWhere(modules, namesProductionPolicy)).toEqual([STEP]);
  });

  it('only the admission step asks the policy for a decision', () => {
    expect(pathsWhere(modules, asksPolicyToDecide)).toEqual([POLICY, STEP].sort());
  });

  it('every module that applies a patch op to state runs the admission step', () => {
    expect(pathsWhere(modules, appliesOpsWithoutStep)).toEqual([]);
    expect(pathsWhere(modules, (module) => module.calls.has(OP_APPLICATION) && module.accesses.has(STEP_FACTORY)))
      .toEqual(['src/domain/services/JoinReducer.ts', 'src/domain/services/JoinReducerSession.ts']);
  });
});

describe('the tripwire trips on a reduction entry that skips the admission step (#1313)', () => {
  const NEW_ENTRY = 'src/domain/services/NewReduction.ts';

  it('reports an entry that defaults to the production policy', () => {
    const facts = factsOf(NEW_ENTRY, 'export function fold(admission = ReferenceAdmissionPolicy.CURRENT) { return admission; }');
    expect(namesProductionPolicy(facts)).toBe(true);
  });

  it('reports an entry that asks the policy by itself', () => {
    const facts = factsOf(NEW_ENTRY, 'export function fold(policy, patch, sha) { policy.requirePatch(patch, sha); }');
    expect(asksPolicyToDecide(facts)).toBe(true);
  });

  it('reports an entry that applies ops without the step, and accepts one that runs it', () => {
    const skipping = 'export function fold(state, op, event) { op.mutate(state, event); }';
    const admitting = 'export function fold(state, op, event) { ReferenceAdmissionStep.under(undefined).admitOp(op, event); op.mutate(state, event); }';
    expect(appliesOpsWithoutStep(factsOf(NEW_ENTRY, skipping))).toBe(true);
    expect(appliesOpsWithoutStep(factsOf(NEW_ENTRY, admitting))).toBe(false);
    expect(appliesOpsWithoutStep(factsOf('src/domain/types/ops/NewOp.ts', skipping))).toBe(false);
  });

  it('does not count a comment that names a policy member', () => {
    const facts = factsOf(NEW_ENTRY, '/** Reads under `ReferenceAdmissionPolicy.CURRENT`; calls policy.requirePatch(). */\nexport const NAME = 1;');
    expect(namesProductionPolicy(facts)).toBe(false);
    expect(asksPolicyToDecide(facts)).toBe(false);
  });
});
