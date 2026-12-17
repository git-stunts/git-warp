import type { FenceState } from './MarkdownStandardsTypes.ts';

const QUOTE_MARKER_RE = /^ {0,3}> ?/;
const COMMENT_START_RE = /^\s*<!--/;
const COMMENT_END = '-->';
const FENCE_OPEN_RE = /^ *(`{3,}|~{3,})(.*)$/;

export type StrippedQuote = Readonly<{ readonly depth: number; readonly rest: string }>;

/**
 * An HTML comment that starts on a line. A `one-line` comment also ends on
 * that line. An `open` comment continues, at most to the end of the
 * blockquote that holds it.
 */
export type CommentStart =
  | Readonly<{ readonly kind: 'one-line' }>
  | Readonly<{ readonly kind: 'open'; readonly quoteDepth: number }>;

export function stripQuotes(line: string): StrippedQuote {
  let rest = line;
  let depth = 0;
  while (true) {
    const match = QUOTE_MARKER_RE.exec(rest);
    if (match === null) {
      return { depth, rest };
    }
    depth += 1;
    rest = rest.slice(match[0].length);
  }
}

export function stripExactQuotes(line: string, depth: number): string | null {
  let rest = line;
  for (let i = 0; i < depth; i += 1) {
    const match = QUOTE_MARKER_RE.exec(rest);
    if (match === null) {
      return null;
    }
    rest = rest.slice(match[0].length);
  }
  return rest;
}

/**
 * True when `line` is outside a blockquote of `quoteDepth` levels. A fenced
 * code block or an HTML comment has no lazy continuation lines, so such a
 * line ends the block together with its blockquote.
 */
export function leavesQuote(line: string, quoteDepth: number): boolean {
  return quoteDepth > 0 && stripExactQuotes(line, quoteDepth) === null;
}

/**
 * Reads a code fence opening at any indentation, so a fence in a list item
 * is found.
 */
export function openFence(line: string): FenceState | null {
  const { depth, rest } = stripQuotes(line);
  const match = FENCE_OPEN_RE.exec(rest);
  if (match === null) {
    return null;
  }
  const marker = match[1] ?? '```';
  const info = match[2] ?? '';
  const ch = marker[0] ?? '`';
  if (ch === '`' && info.includes('`')) {
    return null;
  }
  const lang = (info.trim().split(/\s+/, 1)[0] ?? '').toLowerCase();
  return Object.freeze({ ch, len: marker.length, lang, quoteDepth: depth });
}

export function isClosingFence(line: string, fence: FenceState): boolean {
  const stripped = stripExactQuotes(line, fence.quoteDepth);
  if (stripped === null) {
    return false;
  }
  const trimmed = stripped.replace(/^ */, '');
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fence.ch) {
    count += 1;
  }
  return count >= fence.len && trimmed.slice(count).trim() === '';
}

export function startComment(line: string): CommentStart | null {
  const { depth, rest } = stripQuotes(line);
  if (!COMMENT_START_RE.test(rest)) {
    return null;
  }
  return rest.includes(COMMENT_END) ? { kind: 'one-line' } : { kind: 'open', quoteDepth: depth };
}

export function endsComment(line: string): boolean {
  return line.includes(COMMENT_END);
}
