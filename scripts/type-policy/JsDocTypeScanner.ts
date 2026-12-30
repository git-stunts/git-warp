import ts from 'typescript';

import type { JsDocTypeHit } from './JsDocTypeHit.ts';
import type { JsDocTypeRule } from './JsDocTypeRule.ts';
import { parseTypeScript, visitSyntax } from './TypeScriptSyntax.ts';

// TypeScript parses the type of these tags only in some places, for example a property only
// inside a typedef. It always parses the type of a parameter, so the scan reads them as one.
const CONDITIONALLY_TYPED_TAG_RE = /@(?:property|prop|typedef|callback|template)\b/g;

/** Comments, found between parsed tokens so that a string or a regular expression never opens one. */
function findComments(source: ts.SourceFile): readonly ts.TextRange[] {
  const comments = new Map<number, ts.TextRange>();
  const collect = (node: ts.Node): void => {
    // The end-of-file token owns its JSDoc as a child, so JSDoc must not count as a child.
    const children = node.getChildren(source).filter((child) => !ts.isJSDoc(child));
    if (children.length > 0) {
      children.forEach(collect);
      return;
    }
    const ranges = [
      ...(ts.getLeadingCommentRanges(source.text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(source.text, node.end) ?? []),
    ];
    for (const range of ranges) {
      comments.set(range.pos, range);
    }
  };
  collect(source);
  return [...comments.values()];
}

/** True when the star is the whole type, apart from its modifiers and parentheses. */
function isBareStar(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isJSDocTypeExpression(parent)) {
    return true;
  }
  const isModifier =
    ts.isJSDocNullableType(parent) || ts.isJSDocNonNullableType(parent) || ts.isJSDocOptionalType(parent) ||
    ts.isJSDocVariadicType(parent) || ts.isParenthesizedTypeNode(parent);
  return isModifier && isBareStar(parent);
}

/**
 * True for the name in `(any) => void`. TypeScript reads a parameter named `any` with the implicit
 * type `any`, and an author who writes this means the type. Both readings are a wildcard.
 */
function isUntypedAnyParameter(node: ts.Node): boolean {
  const { parent } = node;
  return ts.isIdentifier(node) && node.text === 'any' &&
    ts.isParameter(parent) && parent.name === node && parent.type === undefined;
}

function ruleFor(node: ts.Node): JsDocTypeRule | null {
  if (node.kind === ts.SyntaxKind.AnyKeyword || isUntypedAnyParameter(node)) {
    return 'jsdocAny';
  }
  if (node.kind !== ts.SyntaxKind.JSDocAllType) {
    return null;
  }
  return isBareStar(node) ? 'jsdocBareStar' : 'jsdocEmbeddedStar';
}

/**
 * True when the parser reported an error in the type. It then drops the rest of the type, as in
 * `{a: any}`, or it recovers and takes the closing brace, as in `{(any, string)}`.
 */
function isMalformed(expression: ts.JSDocTypeExpression): boolean {
  let found = false;
  visitSyntax(expression, (node) => {
    found ||= (node.flags & ts.NodeFlags.ThisNodeHasError) !== 0;
  });
  return found;
}

/**
 * Reports the wildcard tokens of a malformed type up to its closing brace. The parser drops a
 * part of such a type or reads it as a name, and a wildcard in that part must not pass.
 */
function scanMalformedType(text: string, open: number, report: (rule: JsDocTypeRule, position: number) => void): void {
  const end = text.lastIndexOf('*/');
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text, undefined, open, end - open);
  let depth = 0;
  do {
    const token = scanner.scan();
    if (scanner.isUnterminated()) {
      // A lone quote, as in `{don't, any}`, must not hide the rest of the line.
      scanner.resetTokenState(scanner.getTokenStart() + 1);
    }
    if (token === ts.SyntaxKind.OpenBraceToken) {
      depth += 1;
    } else if (token === ts.SyntaxKind.CloseBraceToken) {
      depth -= 1;
    } else if (token === ts.SyntaxKind.AnyKeyword) {
      report('jsdocAny', scanner.getTokenStart());
    } else if (scanner.getTokenText().startsWith('*') && !scanner.hasPrecedingLineBreak()) {
      report('jsdocEmbeddedStar', scanner.getTokenStart());
    }
  } while (depth > 0 && scanner.getTokenEnd() < end);
}

/**
 * The hits of one comment. TypeScript parses JSDoc only where it attaches to a declaration,
 * so the comment gets a declaration of its own here.
 */
function findCommentHits(comment: string, firstLine: number): readonly JsDocTypeHit[] {
  const parsed = parseTypeScript('doc-comment.ts', `${comment.replace(CONDITIONALLY_TYPED_TAG_RE, '@param')}\nlet documented;`);
  const hits: JsDocTypeHit[] = [];
  const report = (rule: JsDocTypeRule, position: number): void => {
    hits.push({ line: firstLine + parsed.getLineAndCharacterOfPosition(position).line, rule });
  };
  for (const doc of parsed.statements.flatMap((statement) => ts.getJSDocCommentsAndTags(statement))) {
    visitSyntax(doc, (node) => {
      const rule = ruleFor(node);
      if (rule !== null) {
        report(rule, node.getStart(parsed));
      }
      if (ts.isJSDocTypeExpression(node) && isMalformed(node)) {
        scanMalformedType(parsed.text, node.pos, report);
      }
    });
  }
  return hits;
}

/** `any` and `*` tokens in the types of JSDoc tags, at most once for each line and rule. */
export function findJsDocTypeHits(fileName: string, content: string): readonly JsDocTypeHit[] {
  const source = parseTypeScript(fileName, content);
  const hits = new Map<string, JsDocTypeHit>();
  for (const range of findComments(source)) {
    const firstLine = source.getLineAndCharacterOfPosition(range.pos).line + 1;
    for (const hit of findCommentHits(content.slice(range.pos, range.end), firstLine)) {
      hits.set(`${hit.line}:${hit.rule}`, hit);
    }
  }
  return [...hits.values()];
}
