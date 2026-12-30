/**
 * Hex Tripwire Test — Patch Serialization Boundary
 *
 * This test enforces P5: "Serialization Is the Codec's Problem."
 * Domain services must not import defaultCodec, call codec.encode(),
 * or call codec.decode() for patch persistence.
 *
 * When this test fails, it means a domain file is speaking bytes
 * instead of domain objects. Fix the file, not the test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..', '..');

/**
 * Files that must be codec-free after the P5 dissolution.
 * Add files here as each artifact family is migrated.
 */
const PATCH_FILES = [
  'src/domain/services/PatchBuilder.ts',
  'src/domain/services/sync/syncPatchLoader.ts',
  'src/domain/services/sync/syncDelta.ts',
  'src/domain/services/sync/syncRequestResponse.ts',
  'src/domain/warp/Writer.ts',
];

// Checkpoint files that are already codec-free (CheckpointService routes
// through CheckpointStorePort when available). The serializer files
// (CheckpointSerializer, StateSerializer, Frontier) are NOT yet in
// the tripwire — they still export legacy serialize/deserialize functions
// used by callers that haven't been migrated (MaterializeController,
// BoundaryTransitionRecord, etc.). Add them when ALL callers are migrated.
const CHECKPOINT_FILES = [
  'src/domain/services/state/checkpointHelpers.ts',
  'src/domain/services/state/checkpointCreate.ts',
  'src/domain/services/state/checkpointLoad.ts',
];

const CODEC_RECEIVER_NAMES = new Set(['_codec', 'codec', 'codecOpt']);

type CodecBoundaryViolation = {
  readonly label: string;
  readonly evidence: string;
};

function collectCodecBoundaryViolations(sourcePath: string, sourceText: string): readonly CodecBoundaryViolation[] {
  const sourceFile = ts.createSourceFile(
    sourcePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const violations: CodecBoundaryViolation[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      collectImportViolation(node, sourceText, violations);
    }
    if (ts.isCallExpression(node)) {
      collectCodecCallViolation(node, sourceText, violations);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

function collectImportViolation(
  node: ts.ImportDeclaration,
  sourceText: string,
  violations: CodecBoundaryViolation[],
): void {
  if (!ts.isStringLiteral(node.moduleSpecifier)) {
    return;
  }
  const modulePath = node.moduleSpecifier.text;
  const defaultImportName = node.importClause?.name?.text;
  if (defaultImportName === 'defaultCodec') {
    violations.push({
      label: 'imports defaultCodec',
      evidence: sourceText.slice(node.getStart(), node.getEnd()),
    });
  }
  if (modulePath.includes('defaultCodec')) {
    violations.push({
      label: 'imports from defaultCodec module',
      evidence: modulePath,
    });
  }
  if (modulePath === 'cbor-x') {
    violations.push({
      label: 'imports cbor-x directly',
      evidence: modulePath,
    });
  }
}

function collectCodecCallViolation(
  node: ts.CallExpression,
  sourceText: string,
  violations: CodecBoundaryViolation[],
): void {
  const callee = unwrapped(node.expression);
  const methodName = accessedName(callee);
  if (methodName !== 'encode' && methodName !== 'decode') {
    return;
  }
  const receiver = isAccess(callee) ? unwrapped(callee.expression) : null;
  if (receiver === null || !isCodecReceiver(receiver)) {
    return;
  }
  violations.push({
    label: `calls ${sourceText.slice(receiver.getStart(), receiver.getEnd())}.${methodName}()`,
    evidence: sourceText.slice(node.expression.getStart(), node.expression.getEnd()),
  });
}

function isAccess(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/** The expression inside parentheses, casts and non-null assertions, which change no receiver. */
function unwrapped(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isNonNullExpression(inner)) {
    inner = inner.expression;
  }
  return inner;
}

/** The member an access names: `a.b`, `a?.b`, `a.#b` and `a['b']` all name `b`. */
function accessedName(node: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text.replace(/^#/u, '');
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return null;
}

/** A codec by its own name, or the codec member of any owner, however deep the owner is nested. */
function isCodecReceiver(node: ts.Expression): boolean {
  const name = ts.isIdentifier(node) ? node.text : accessedName(node);
  return name !== null && CODEC_RECEIVER_NAMES.has(name);
}

/**
 * Runs tripwire checks on a list of files.
 * @param {string} suiteName
 * @param {string[]} files
 */
function tripwireSuite(suiteName, files) {
  describe(suiteName, () => {
    for (const relPath of files) {
      describe(relPath, () => {
        const absPath = resolve(ROOT, relPath);
        const source = readFileSync(absPath, 'utf-8');

        it('must not import codecs or call codec encode/decode', () => {
          const violations = collectCodecBoundaryViolations(relPath, source);
          expect(
            violations,
            `${relPath} violates P5 codec boundary policy`,
          ).toEqual([]);
        });
      });
    }
  });
}

/**
 * Index files that are codec-free after the Slice 3 dissolution.
 * LogicalBitmapIndexBuilder, PropertyIndexBuilder: serialize() deleted,
 * only yieldShards() remains (returns IndexShard domain objects).
 * LogicalIndexBuildService: build() deleted, only buildStream()/buildShards()
 * remain (return IndexShard domain objects).
 */
const INDEX_FILES = [
  'src/domain/services/index/LogicalBitmapIndexBuilder.ts',
  'src/domain/services/index/PropertyIndexBuilder.ts',
  'src/domain/services/index/LogicalIndexBuildService.ts',
];

tripwireSuite('P5 tripwire: patch files must not touch codec/bytes', PATCH_FILES);
tripwireSuite('P5 tripwire: checkpoint files must not touch codec/bytes', CHECKPOINT_FILES);
tripwireSuite('P5 tripwire: index builder files must not touch codec/bytes', INDEX_FILES);

describe('P5 tripwire: codec receivers the checker recognizes', () => {
  function labels(statement: string): readonly string[] {
    return collectCodecBoundaryViolations('fixture.ts', statement).map(({ label }) => label);
  }

  it.each([
    ['a bare codec', 'codec.encode(patch);', 'calls codec.encode()'],
    ['the codec of this object', 'this._codec.decode(bytes);', 'calls this._codec.decode()'],
    ['a private codec', 'class A { #codec; read() { return this.#codec.decode(bytes); } }', 'calls this.#codec.decode()'],
    ['the codec of a nested owner', 'this._graph._codec.encode(patch);', 'calls this._graph._codec.encode()'],
    ['the codec of an options bag', 'options.ports.codec.decode(bytes);', 'calls options.ports.codec.decode()'],
    ['the codec of a call result', 'this.host().codec.encode(patch);', 'calls this.host().codec.encode()'],
    ['an optional codec', 'this._graph?._codec?.encode(patch);', 'calls this._graph?._codec.encode()'],
    ['an asserted codec', '(this._graph._codec as CodecPort)!.encode(patch);', 'calls this._graph._codec.encode()'],
    ['a codec by element access', "host['_codec']['encode'](patch);", "calls host['_codec'].encode()"],
    ['a codec call inside another call', 'storage.write(host._codec.encode(patch));', 'calls host._codec.encode()'],
  ])('finds %s', (_name, statement, label) => {
    expect(labels(statement)).toEqual([label]);
  });

  it.each([
    ['a journal call', 'await this._patchJournal.appendPatch(request);'],
    ['a journal of the same nested owner', 'await this._graph._patchJournal.readPatch(message);'],
    ['an adapter that owns its encoding', 'this._graph._checkpointStore.encode(state);'],
    ['the text encoder of an owner', 'this._ports.text.encode(value); new TextEncoder().encode(value);'],
    ['the commit message codec', 'this._graph._commitMessageCodec.decodePatch(message);'],
    ['another method of a codec', 'this._graph._codec.toString();'],
    ['an owner that a codec holds', 'this._codec.metrics.encode(value);'],
    ['a member the source cannot name', 'host[member].encode(value); codec[method](value);'],
    ['a bare function', 'encode(value);'],
    ['a codec passed on without a call', 'createStore({ codec: this._graph._codec, encode: this._graph._codec.encode });'],
  ])('admits %s', (_name, statement) => {
    expect(labels(statement)).toEqual([]);
  });
});
