import ts from 'typescript';
import ErrorCodeConstant from './ErrorCodeConstant.ts';
import ErrorCodeLiteral from './ErrorCodeLiteral.ts';
import CODE from './ErrorCodePattern.ts';
/** Classes that may own codes: error classes, and per-family code classes for codes thrown on `WarpError` (#265 ruling B1). */
const OWNER_CLASS = /(?:Error|ErrorCodes)$/u;
const ERROR_CLASS = /Error$/u;

type Found = { readonly literals: ErrorCodeLiteral[]; readonly constants: ErrorCodeConstant[] };

/**
 * The error codes one source file passes as string literals, and the codes it
 * owns as `static readonly` constants. A literal site is a code argument after
 * the message of `new <Name>Error(...)` or of `super(...)` in an error class,
 * or a `code: '<CODE>'` property.
 */
export default class ErrorCodeSourceScan {
  readonly literals: readonly ErrorCodeLiteral[];
  readonly constants: readonly ErrorCodeConstant[];

  private constructor(found: Found) {
    this.literals = Object.freeze([...found.literals]);
    this.constants = Object.freeze([...found.constants]);
    Object.freeze(this);
  }

  static of(file: string, source: string): ErrorCodeSourceScan {
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found: Found = { literals: [], constants: [] };
    visit(sourceFile, sourceFile, found);
    return new ErrorCodeSourceScan(found);
  }
}

function visit(node: ts.Node, sourceFile: ts.SourceFile, found: Found): void {
  for (const literal of codeLiterals(node)) {
    found.literals.push(new ErrorCodeLiteral({
      file: sourceFile.fileName, line: lineOf(literal, sourceFile), code: literal.text, thrower: throwerOf(literal),
    }));
  }
  const constant = ownedConstant(node, sourceFile.fileName);
  if (constant !== null) {
    found.constants.push(constant);
  }
  ts.forEachChild(node, (child) => { visit(child, sourceFile, found); });
}

/** Each throw form that can pass a code literal; a node matches at most one. */
const LITERAL_FORMS: ReadonlyArray<(node: ts.Node) => readonly ts.StringLiteralLike[]> = Object.freeze([
  errorConstructionCodes,
  errorSuperCallCodes,
  codePropertyLiteral,
]);

function codeLiterals(node: ts.Node): readonly ts.StringLiteralLike[] {
  return LITERAL_FORMS.flatMap((form) => form(node));
}

/** `new <Name>Error(message, 'CODE', ...)`. */
function errorConstructionCodes(node: ts.Node): readonly ts.StringLiteralLike[] {
  return ts.isNewExpression(node) && isErrorCallee(node.expression) ? codeArguments(node.arguments) : [];
}

/** `super(message, 'CODE', ...)` inside a class whose name ends in `Error`. */
function errorSuperCallCodes(node: ts.Node): readonly ts.StringLiteralLike[] {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword && ERROR_CLASS.test(enclosingClassName(node))
    ? codeArguments(node.arguments)
    : [];
}

/** `code: 'CODE'` in an object literal. */
function codePropertyLiteral(node: ts.Node): readonly ts.StringLiteralLike[] {
  return ts.isPropertyAssignment(node) && propertyName(node.name) === 'code' && isCode(node.initializer) ? [node.initializer] : [];
}

/** The error class whose construction or `super` call receives the literal; empty for any other call or none. */
function throwerOf(literal: ts.Node): string {
  const call = ts.findAncestor(literal.parent, (node) => ts.isNewExpression(node) || ts.isCallExpression(node));
  if (call === undefined) {
    return '';
  }
  return ts.isNewExpression(call) ? constructedErrorName(call) : superErrorName(call);
}

function constructedErrorName(call: ts.NewExpression): string {
  return ts.isIdentifier(call.expression) && ERROR_CLASS.test(call.expression.text) ? call.expression.text : '';
}

function superErrorName(call: ts.Node): string {
  return ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.SuperKeyword ? enclosingClassName(call) : '';
}

/** Arguments after the message that are code literals; `new FooError` without parentheses has none. */
function codeArguments(args: readonly ts.Expression[] | undefined): readonly ts.StringLiteralLike[] {
  return (args ?? []).slice(1).filter(isCode);
}

function isCode(expression: ts.Expression): expression is ts.StringLiteralLike {
  return ts.isStringLiteralLike(expression) && CODE.test(expression.text);
}

function isErrorCallee(expression: ts.Expression): boolean {
  return ts.isIdentifier(expression) && ERROR_CLASS.test(expression.text);
}

function ownedConstant(node: ts.Node, file: string): ErrorCodeConstant | null {
  const found = staticCode(node);
  if (found === null) {
    return null;
  }
  const owner = enclosingClassName(found.declaration);
  const name = propertyName(found.declaration.name);
  return OWNER_CLASS.test(owner) && name !== null ? new ErrorCodeConstant({ file, owner, name, code: found.code }) : null;
}

/** A `static readonly` property initialized with a code literal. */
function staticCode(node: ts.Node): Readonly<{ declaration: ts.PropertyDeclaration; code: string }> | null {
  if (!ts.isPropertyDeclaration(node) || !isStaticReadonly(node)) {
    return null;
  }
  const { initializer } = node;
  return initializer !== undefined && isCode(initializer) ? { declaration: node, code: initializer.text } : null;
}

function isStaticReadonly(node: ts.PropertyDeclaration): boolean {
  const kinds = new Set((node.modifiers ?? []).map((modifier) => modifier.kind));
  return kinds.has(ts.SyntaxKind.StaticKeyword) && kinds.has(ts.SyntaxKind.ReadonlyKeyword);
}

/** The name of the class around `node`; empty outside a class or in an anonymous class. */
function enclosingClassName(node: ts.Node): string {
  return ts.findAncestor(node.parent, ts.isClassLike)?.name?.text ?? '';
}

function propertyName(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null;
}

function lineOf(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}
