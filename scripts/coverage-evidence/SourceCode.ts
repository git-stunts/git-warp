// SPDX-License-Identifier: Apache-2.0

import ts from 'typescript';

import type { SourcePosition } from './SourceRange.ts';

/** One code token. `decisions` holds the start of each `if` statement whose condition has the token. */
export type CodeToken = { readonly position: SourcePosition; readonly decisions: readonly SourcePosition[] };

const PUNCTUATION: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CloseBraceToken, ts.SyntaxKind.OpenParenToken, ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.OpenBracketToken, ts.SyntaxKind.CloseBracketToken, ts.SyntaxKind.SemicolonToken, ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.QuestionToken, ts.SyntaxKind.ColonToken, ts.SyntaxKind.EndOfFileToken,
]);

/** The text after each placeholder of a template. `recordTemplateText` records it with the template. */
const TEMPLATE_TEXT: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail]);

/**
 * The code tokens of one TypeScript file by line. Comments, types and punctuation are not
 * code here: a change of only those runs nothing, so it needs no coverage. An empty `[]` or `{}`
 * value is code, although it is only punctuation.
 */
export default class SourceCode {
  private readonly file: ts.SourceFile;
  private readonly tokens = new Map<number, CodeToken[]>();

  constructor(path: string, text: string) {
    this.file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    this.visit(this.file, []);
    Object.freeze(this);
  }

  /** The code tokens on the 1-based `line`. A template that spans lines has one on each of them. */
  tokensOn(line: number): readonly CodeToken[] {
    return this.tokens.get(line) ?? [];
  }

  private visit(node: ts.Node, decisions: readonly SourcePosition[]): void {
    if (runsNothing(node)) return;
    this.recordOwnText(node, decisions);
    for (const child of node.getChildren(this.file)) this.visit(child, this.decisionsOf(child, node, decisions));
  }

  /** Records the code of `node` that none of its children holds. */
  private recordOwnText(node: ts.Node, decisions: readonly SourcePosition[]): void {
    if (isEmptyLiteral(node)) this.add(this.startOf(node).line, { position: this.startOf(node), decisions });
    else if (ts.isTemplateExpression(node)) this.recordTemplateText(node, decisions);
    else if (node.getChildCount(this.file) === 0) this.record(node, decisions, this.startOf(node));
  }

  /** The `if` statements that `child` decides, from those that its parent `node` decides. */
  private decisionsOf(child: ts.Node, node: ts.Node, decisions: readonly SourcePosition[]): readonly SourcePosition[] {
    // The body of a function in a condition does not belong to that condition.
    if (ts.isFunctionLike(node)) return [];
    if (!ts.isIfStatement(node) || child !== node.expression) return decisions;
    return [...decisions, this.startOf(node)];
  }

  /**
   * The text after a placeholder runs when the whole template does, so it takes the position of
   * the template. The report range of the last arm in the placeholder can end with its line, and
   * then it holds the start of that text.
   */
  private recordTemplateText(template: ts.TemplateExpression, decisions: readonly SourcePosition[]): void {
    for (const { literal } of template.templateSpans) this.record(literal, decisions, this.startOf(template));
  }

  private record(token: ts.Node, decisions: readonly SourcePosition[], position: SourcePosition): void {
    // An empty list has no text.
    if (token.end === token.pos) return;
    // Each line of a template takes one position: a report range can end with the line on which
    // its last token starts.
    const last = this.positionAt(token.end);
    for (let { line } = this.startOf(token); line <= last.line; line += 1) this.add(line, { position, decisions });
  }

  private add(line: number, token: CodeToken): void {
    const listed = this.tokens.get(line) ?? [];
    listed.push(token);
    this.tokens.set(line, listed);
  }

  private startOf(node: ts.Node): SourcePosition {
    return this.positionAt(node.getStart(this.file));
  }

  private positionAt(offset: number): SourcePosition {
    const { line, character } = this.file.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character };
  }
}

function runsNothing(node: ts.Node): boolean {
  return PUNCTUATION.has(node.kind) || TEMPLATE_TEXT.has(node.kind) || isTypeOnly(node);
}

/** An array or object literal without a token of its own. */
function isEmptyLiteral(node: ts.Node): boolean {
  if (ts.isArrayLiteralExpression(node)) return node.elements.length === 0;
  return ts.isObjectLiteralExpression(node) && node.properties.length === 0;
}

function isTypeOnly(node: ts.Node): boolean {
  return ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isJSDoc(node);
}
