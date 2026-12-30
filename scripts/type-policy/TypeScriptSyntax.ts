import ts from 'typescript';

/** Parses one source text with TypeScript's error-tolerant parser. */
export function parseTypeScript(fileName: string, content: string): ts.SourceFile {
  return ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
}

/** Visits a syntax node and every descendant outside JSDoc trees. */
export function visitSyntax(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => visitSyntax(child, visit));
}
