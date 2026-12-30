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

/**
 * The code tokens of one TypeScript file by line. Comments, types and punctuation are not
 * code here: a change of only those runs nothing, so it needs no coverage.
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
    const children = node.getChildren(this.file);
    if (children.length === 0) this.record(node, decisions);
    for (const child of children) this.visit(child, this.decisionsOf(child, node, decisions));
  }

  /** The `if` statements that `child` decides, from those that its parent `node` decides. */
  private decisionsOf(child: ts.Node, node: ts.Node, decisions: readonly SourcePosition[]): readonly SourcePosition[] {
    // The body of a function in a condition does not belong to that condition.
    if (ts.isFunctionLike(node)) return [];
    if (!ts.isIfStatement(node) || child !== node.expression) return decisions;
    return [...decisions, this.positionAt(node.getStart(this.file))];
  }

  private record(token: ts.Node, decisions: readonly SourcePosition[]): void {
    // An empty list has no text.
    if (token.end === token.pos) return;
    // Each line of a template takes the position of its start: a report range can end with the
    // line on which its last token starts.
    const position = this.positionAt(token.getStart(this.file));
    const last = this.positionAt(token.end);
    for (let { line } = position; line <= last.line; line += 1) {
      const listed = this.tokens.get(line) ?? [];
      listed.push({ position, decisions });
      this.tokens.set(line, listed);
    }
  }

  private positionAt(offset: number): SourcePosition {
    const { line, character } = this.file.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character };
  }
}

function runsNothing(node: ts.Node): boolean {
  return PUNCTUATION.has(node.kind) || isTypeOnly(node);
}

function isTypeOnly(node: ts.Node): boolean {
  return ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isJSDoc(node);
}
