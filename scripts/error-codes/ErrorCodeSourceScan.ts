import ts from 'typescript';
import ErrorCodeConstant from './ErrorCodeConstant.ts';
import ErrorCodeLiteral from './ErrorCodeLiteral.ts';
import CODE from './ErrorCodePattern.ts';

/** Classes that may own codes: error classes, and per-family code classes for codes thrown on `WarpError` (#265 ruling B1). */
const OWNER_CLASS = /(?:Error|ErrorCodes)$/u;
/** An error class, or an error factory function such as `chartError(...)`. */
const ERROR_NAME = /Error$/u;
/** A declared value that is an error code even outside a throw: the `E_` family. */
const ERROR_CODE_VALUE = /^E_/u;
/** An `E_`-prefixed code value; the pinned census counts only these (#265 ruling: other result codes are a follow-up). */
const CODE_VALUE = /^E_[A-Z0-9_]+$/u;
/** Logger methods; a `code:` property passed to one names a log event, not an error (#265 review). */
const LOG_METHODS: ReadonlySet<string> = new Set(['trace', 'debug', 'info', 'warn', 'error', 'log']);
/** Operators whose right side is a fallback value: `a ?? 'CODE'`, `a || 'CODE'`. */
const DEFAULT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);

type Found = { readonly literals: ErrorCodeLiteral[]; readonly constants: ErrorCodeConstant[]; readonly values: string[] };

/**
 * The error codes of one source file, read two ways.
 *
 * `values` is the lexical census that the pin compares: every `E_` code-shaped
 * string token outside comments and logger-call arguments. It needs no
 * knowledge of throw forms, so a helper, a static factory or a conditional
 * initializer cannot hide a value from it.
 *
 * `literals` and `constants` drive adoption: the literal sites a family must
 * replace, and the owner constants that replace them. A literal site is:
 * - a code argument, in any position, of `new <Name>Error(...)`, of an error
 *   factory call `<name>Error(...)`, or of `super(...)` in an error class,
 *   also as a `??` or `||` fallback or a `?:` branch;
 * - a `code: '<CODE>'` property, unless it is passed to a logger method;
 * - an `E_` value declared as a module constant, or as a class property that
 *   is not an owner constant, and any class property named `code`.
 */
export default class ErrorCodeSourceScan {
  readonly literals: readonly ErrorCodeLiteral[];
  readonly constants: readonly ErrorCodeConstant[];
  readonly values: readonly string[];

  private constructor(found: Found) {
    this.literals = Object.freeze([...found.literals]);
    this.constants = Object.freeze([...found.constants]);
    this.values = Object.freeze([...found.values]);
    Object.freeze(this);
  }

  static of(file: string, source: string): ErrorCodeSourceScan {
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found: Found = { literals: [], constants: [], values: [] };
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
  if (isCodeValueToken(node)) {
    found.values.push(node.text);
  }
  ts.forEachChild(node, (child) => { visit(child, sourceFile, found); });
}

/** Each form that can emit a code literal; a node matches at most one. */
const LITERAL_FORMS: ReadonlyArray<(node: ts.Node) => readonly ts.StringLiteralLike[]> = Object.freeze([
  errorCallCodes,
  errorSuperCallCodes,
  codePropertyLiteral,
  declaredModuleCode,
  declaredPropertyCode,
]);

/**
 * The lexical census of #265: a string token (not a comment) whose whole text is
 * `E_` and upper-case words, wherever it stands — argument, initializer, choice,
 * comparison or string-literal type — except a logger-call argument.
 */
function isCodeValueToken(node: ts.Node): node is ts.StringLiteralLike {
  return ts.isStringLiteralLike(node) && CODE_VALUE.test(node.text) && !isLogArgument(node);
}

function codeLiterals(node: ts.Node): readonly ts.StringLiteralLike[] {
  return LITERAL_FORMS.flatMap((form) => form(node));
}

/** `new <Name>Error(...)` or `<name>Error(...)`: every code-shaped argument, so a code passed first counts too. */
function errorCallCodes(node: ts.Node): readonly ts.StringLiteralLike[] {
  return (ts.isNewExpression(node) || ts.isCallExpression(node)) && errorCalleeName(node) !== '' ? codeArguments(node.arguments) : [];
}

/** `super(...)` inside a class whose name ends in `Error`. */
function errorSuperCallCodes(node: ts.Node): readonly ts.StringLiteralLike[] {
  return ts.isCallExpression(node) && isSuperCall(node) && ERROR_NAME.test(enclosingClassName(node)) ? codeArguments(node.arguments) : [];
}

/** `code: 'CODE'` in an object literal that is not a logger argument. */
function codePropertyLiteral(node: ts.Node): readonly ts.StringLiteralLike[] {
  if (!ts.isPropertyAssignment(node) || propertyName(node.name) !== 'code' || isLogArgument(node)) {
    return [];
  }
  const inner = unwrap(node.initializer);
  return isCode(inner) ? [inner] : [];
}

/** `const NAME = 'E_...'`. */
function declaredModuleCode(node: ts.Node): readonly ts.StringLiteralLike[] {
  if (!ts.isVariableDeclaration(node) || node.initializer === undefined) {
    return [];
  }
  const inner = unwrap(node.initializer);
  return isErrorCodeValue(inner) ? [inner] : [];
}

/** A class property holding an `E_` value, or any property named `code`, that is not an owner constant. */
function declaredPropertyCode(node: ts.Node): readonly ts.StringLiteralLike[] {
  if (!ts.isPropertyDeclaration(node) || isOwnerConstant(node)) {
    return [];
  }
  const code = codeValue(node);
  return code !== null && holdsErrorCode(node, code) ? [code] : [];
}

function holdsErrorCode(node: ts.PropertyDeclaration, code: ts.StringLiteralLike): boolean {
  return propertyName(node.name) === 'code' || ERROR_CODE_VALUE.test(code.text);
}

function isErrorCodeValue(expression: ts.Expression): expression is ts.StringLiteralLike {
  return isCode(expression) && ERROR_CODE_VALUE.test(expression.text);
}

/** A literal inside an argument of `<receiver>.<logMethod>(...)`. */
function isLogArgument(node: ts.Node): boolean {
  return ts.findAncestor(node.parent, (ancestor) => isLogCallWithArgument(ancestor, node)) !== undefined;
}

function isLogCallWithArgument(ancestor: ts.Node, node: ts.Node): boolean {
  if (!ts.isCallExpression(ancestor) || !ts.isPropertyAccessExpression(ancestor.expression)) {
    return false;
  }
  return LOG_METHODS.has(ancestor.expression.name.text)
    && ancestor.arguments.some((arg) => node.pos >= arg.pos && node.end <= arg.end);
}

/** The error class or factory that receives the literal; empty for any other call, or none. */
function throwerOf(literal: ts.Node): string {
  const call = nearestCall(literal);
  if (call === undefined) {
    return '';
  }
  return ts.isCallExpression(call) && isSuperCall(call) ? enclosingClassName(call) : errorCalleeName(call);
}

function nearestCall(node: ts.Node): ts.NewExpression | ts.CallExpression | undefined {
  return ts.findAncestor(node.parent, isCallLike);
}

function isCallLike(node: ts.Node): node is ts.NewExpression | ts.CallExpression {
  return ts.isNewExpression(node) || ts.isCallExpression(node);
}

/** The callee name when it is an identifier ending in `Error`; empty otherwise. */
function errorCalleeName(call: ts.NewExpression | ts.CallExpression): string {
  return ts.isIdentifier(call.expression) && ERROR_NAME.test(call.expression.text) ? call.expression.text : '';
}

function isSuperCall(call: ts.CallExpression): boolean {
  return call.expression.kind === ts.SyntaxKind.SuperKeyword;
}

/** Code-shaped arguments; `new FooError` without parentheses has none. */
function codeArguments(args: readonly ts.Expression[] | undefined): readonly ts.StringLiteralLike[] {
  return (args ?? []).flatMap(argumentCodes);
}

/** A code literal, or the code literals a default (`a ?? 'CODE'`, `a || 'CODE'`) or a choice (`c ? 'A' : 'B'`) can yield. */
function argumentCodes(expression: ts.Expression): readonly ts.StringLiteralLike[] {
  const inner = unwrap(expression);
  if (ts.isBinaryExpression(inner) && DEFAULT_OPERATORS.has(inner.operatorToken.kind)) {
    return [...argumentCodes(inner.left), ...argumentCodes(inner.right)];
  }
  if (ts.isConditionalExpression(inner)) {
    return [...argumentCodes(inner.whenTrue), ...argumentCodes(inner.whenFalse)];
  }
  return isCode(inner) ? [inner] : [];
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

function isCode(expression: ts.Expression): expression is ts.StringLiteralLike {
  return ts.isStringLiteralLike(expression) && CODE.test(expression.text);
}

function ownedConstant(node: ts.Node, file: string): ErrorCodeConstant | null {
  if (!ts.isPropertyDeclaration(node) || !isOwnerConstant(node)) {
    return null;
  }
  const code = codeValue(node);
  // A computed property name has no plain name; the owner is still recorded.
  return code === null ? null : new ErrorCodeConstant({ file, owner: enclosingClassName(node), name: propertyName(node.name) ?? '', code: code.text });
}

/** A static property, readonly or not, of an error class or a family code class. */
function isOwnerConstant(node: ts.PropertyDeclaration): boolean {
  const isStatic = (node.modifiers ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
  return isStatic && OWNER_CLASS.test(enclosingClassName(node));
}

/** The code literal a property is initialized with, if any. */
function codeValue(node: ts.PropertyDeclaration): ts.StringLiteralLike | null {
  if (node.initializer === undefined) {
    return null;
  }
  const inner = unwrap(node.initializer);
  return isCode(inner) ? inner : null;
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
