import type { FenceState } from './MarkdownStandardsTypes.ts';

const QUOTE_MARKER_RE = /^ {0,3}> ?/;
const COMMENT_START_RE = /^\s*<!--/;
const COMMENT_END = '-->';
const FENCE_OPEN_RE = /^( *)(`{3,}|~{3,})(.*)$/;
const LIST_MARKER_RE = /^( *)([-*+]|\d{1,9}[.)])( +|$)/;
/** A line of three or more `-`, `*`, or `_`; it is not a list item. */
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const TAB_STOP = 4;
/** Most spaces that a fence marker can have past its container's indentation. */
const MAX_FENCE_INDENT = 3;
/** Most spaces after a list marker that count as part of the marker. */
const MAX_LIST_MARKER_PADDING = 4;

export type StrippedQuote = Readonly<{ readonly depth: number; readonly rest: string }>;
type ListItemLine = Readonly<{ readonly markerIndent: number; readonly contentIndent: number }>;
type FencePosition = Readonly<{ readonly quoteDepth: number; readonly indent: number }>;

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
 * Counts the columns of leading white space. As in CommonMark, a tab moves
 * to the next multiple of `TAB_STOP` columns.
 */
function indentWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch === '\t') {
      width += TAB_STOP - (width % TAB_STOP);
    } else if (ch === ' ') {
      width += 1;
    } else {
      break;
    }
  }
  return width;
}

function readListItem(text: string): ListItemLine | null {
  const match = THEMATIC_BREAK_RE.test(text) ? null : LIST_MARKER_RE.exec(text);
  if (match === null) {
    return null;
  }
  const markerIndent = (match[1] ?? '').length;
  const padding = (match[3] ?? '').length;
  const counted = padding >= 1 && padding <= MAX_LIST_MARKER_PADDING ? padding : 1;
  return { markerIndent, contentIndent: markerIndent + (match[2] ?? '').length + counted };
}

/**
 * Finds the content indentation of the list item that holds a fence, or 0
 * when no list item holds it. It reads the lines before the fence, from the
 * nearest one. A list item whose content starts at or before the fence holds
 * it. Any other line lowers the limit to its own indentation, because a list
 * item with deeper content ended at that line.
 */
function enclosingListContentIndent(lines: readonly string[], index: number, position: FencePosition): number {
  let limit = position.indent;
  for (let i = index - 1; i >= 0 && limit > 0; i -= 1) {
    const text = stripExactQuotes(lines[i] ?? '', position.quoteDepth);
    if (text === null) {
      return 0;
    }
    if (text.trim() === '') {
      continue;
    }
    const item = readListItem(text);
    if (item !== null && item.contentIndent <= limit) {
      return item.contentIndent;
    }
    limit = Math.min(limit, item === null ? indentWidth(text) : item.markerIndent);
  }
  return 0;
}

/**
 * Reads a code fence opening at `lines[index]`, at any indentation, so a
 * fence in a list item is found.
 */
export function openFence(lines: readonly string[], index: number): FenceState | null {
  const { depth, rest } = stripQuotes(lines[index] ?? '');
  const match = FENCE_OPEN_RE.exec(rest);
  if (match === null) {
    return null;
  }
  const indent = (match[1] ?? '').length;
  const marker = match[2] ?? '```';
  const info = match[3] ?? '';
  const ch = marker[0] ?? '`';
  if (ch === '`' && info.includes('`')) {
    return null;
  }
  const lang = (info.trim().split(/\s+/, 1)[0] ?? '').toLowerCase();
  const containerIndent = enclosingListContentIndent(lines, index, { quoteDepth: depth, indent });
  return Object.freeze({ ch, len: marker.length, lang, quoteDepth: depth, indent, containerIndent });
}

/**
 * True when `line` is outside the blockquote or the list item that holds
 * `fence`. A fenced code block has no lazy continuation lines, so the first
 * non-blank line with less indentation than the list item's content ends it.
 */
export function leavesFenceContainer(line: string, fence: FenceState): boolean {
  const inner = stripExactQuotes(line, fence.quoteDepth);
  if (inner === null) {
    return true;
  }
  return inner.trim() !== '' && indentWidth(inner) < fence.containerIndent;
}

export function isClosingFence(line: string, fence: FenceState): boolean {
  const stripped = stripExactQuotes(line, fence.quoteDepth);
  if (stripped === null) {
    return false;
  }
  // CommonMark permits three spaces past the container. A marker that is not
  // deeper than the opening marker also closes, because `openFence` accepts
  // an opening marker at any indentation.
  if (indentWidth(stripped) > Math.max(fence.indent, fence.containerIndent + MAX_FENCE_INDENT)) {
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
