import ts from 'typescript';

import type { JsDocTypeHit } from './JsDocTypeHit.ts';
import type { JsDocTypeRule } from './JsDocTypeRule.ts';
import { parseTypeScript, visitSyntax } from './TypeScriptSyntax.ts';

// TypeScript parses JSDoc only where it attaches to a declaration. This scan covers every doc
// comment, so it finds the tag and its braces here and gives only the type text to the parser.
const TYPED_TAG_RE =
  /(?:^\/\*\*|^[ \t]*\*?)[ \t]*@(?:type|param|returns|return|property|prop|typedef|callback|template)[ \t]*\{/gm;
const CONTINUATION_RE = /\n[ \t]*\*(?!\/)/g;

/** Doc comments, found between parsed tokens so that a string or a regular expression never opens one. */
function findDocComments(source: ts.SourceFile): readonly ts.TextRange[] {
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
      if (source.text.startsWith('/**', range.pos)) {
        comments.set(range.pos, range);
      }
    }
  };
  collect(source);
  return [...comments.values()];
}

/** The text inside the brace at `open`, up to its matching brace outside quotes. */
function bracedText(comment: string, open: number): string {
  let depth = 0;
  let quote = '';
  for (let i = open; i < comment.length; i++) {
    const char = comment.charAt(i);
    if (quote !== '') {
      quote = char === quote ? '' : quote;
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return comment.slice(open + 1, i);
      }
    }
  }
  return comment.slice(open + 1).replace(/\*\/$/, '');
}

/** Drops the whole-type `...` and `=` modifiers, which only JSDoc parses, keeping line positions. */
function withoutModifiers(typeText: string): string {
  return typeText.replace(/^(\s*)\.\.\./, '$1').replace(/=(\s*)$/, '$1');
}

/** True when the star is the whole type, apart from nullability marks and parentheses. */
function isBareStar(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isTypeAliasDeclaration(parent)) {
    return true;
  }
  const isModifier =
    ts.isJSDocNullableType(parent) || ts.isJSDocNonNullableType(parent) || ts.isParenthesizedTypeNode(parent);
  return isModifier && isBareStar(parent);
}

function ruleFor(node: ts.Node): JsDocTypeRule | null {
  if (node.kind === ts.SyntaxKind.AnyKeyword) {
    return 'jsdocAny';
  }
  if (node.kind !== ts.SyntaxKind.JSDocAllType) {
    return null;
  }
  return isBareStar(node) ? 'jsdocBareStar' : 'jsdocEmbeddedStar';
}

function findTypeHits(typeText: string, firstLine: number): readonly JsDocTypeHit[] {
  const parsed = parseTypeScript('jsdoc-type.ts', `type JsDocType = ${withoutModifiers(typeText)};`);
  const hits: JsDocTypeHit[] = [];
  visitSyntax(parsed, (node) => {
    const rule = ruleFor(node);
    if (rule !== null) {
      const offset = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line;
      hits.push({ line: firstLine + offset, rule });
    }
  });
  return hits;
}

/** `any` and `*` tokens in the braced types of JSDoc tags, at most once for each line and rule. */
export function findJsDocTypeHits(fileName: string, content: string): readonly JsDocTypeHit[] {
  const source = parseTypeScript(fileName, content);
  const hits = new Map<string, JsDocTypeHit>();
  for (const range of findDocComments(source)) {
    const comment = content.slice(range.pos, range.end);
    for (const match of comment.matchAll(TYPED_TAG_RE)) {
      const open = match.index + match[0].length - 1;
      const typeText = bracedText(comment, open).replace(CONTINUATION_RE, '\n');
      const firstLine = source.getLineAndCharacterOfPosition(range.pos + open).line + 1;
      for (const hit of findTypeHits(typeText, firstLine)) {
        hits.set(`${hit.line}:${hit.rule}`, hit);
      }
    }
  }
  return [...hits.values()];
}
