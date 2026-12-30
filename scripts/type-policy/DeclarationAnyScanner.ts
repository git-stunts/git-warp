import ts from 'typescript';

import { parseTypeScript, visitSyntax } from './TypeScriptSyntax.ts';

/** Reports each line of a declaration file that holds an explicit `any` type token. */
export function findDeclarationAnyViolations(content: string, fileName = 'index.d.ts'): string[] {
  const source = parseTypeScript(fileName, content);
  const lines = new Set<number>();
  visitSyntax(source, (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    }
  });
  return [...lines].map((line) => `${fileName}:${line}: 'any' in type declaration`);
}
