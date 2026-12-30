import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { listFiles } from './PackedArtifactFiles.ts';

/** The compiler indents by four spaces and has no option for another width. */
const EMITTED_LEVELS = /^(?: {4})+/u;
const EMITTED_WIDTH = 4;

/**
 * Indents emitted JavaScript by one space for each level. Every line keeps its
 * number and its tokens, so a stack trace names the same file, line, and
 * function. A line that starts inside a literal keeps all of its bytes.
 */
export function compactIndentation(source: string): string {
  const file = ts.createSourceFile('emitted.js', source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const literalLines = linesInsideLiterals(file);
  // The line starts of the compiler, which also ends a line at a lone CR, U+2028 and U+2029.
  return file.getLineStarts().map((start, index, starts) => {
    const line = source.slice(start, starts[index + 1]);
    return literalLines.has(index)
      ? line
      : line.replace(EMITTED_LEVELS, (indentation) => ' '.repeat(indentation.length / EMITTED_WIDTH));
  }).join('');
}

/** Compacts every JavaScript file below a build output directory. */
export default function compactPackageIndentation(directory: string): void {
  for (const path of listFiles(directory, '.js')) {
    writeFileSync(path, compactIndentation(readFileSync(path, 'utf8')));
  }
}

function linesInsideLiterals(file: ts.SourceFile): ReadonlySet<number> {
  const lines = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isLiteralExpression(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const last = file.getLineAndCharacterOfPosition(node.end).line;
      for (let line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1; line <= last; line += 1) {
        lines.add(line);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}
