import { frontmatterEndLine } from './FrontmatterValidator.ts';
import {
  endsComment,
  isClosingFence,
  leavesFenceContainer,
  leavesQuote,
  openFence,
  startComment,
  stripExactQuotes,
  stripQuotes,
} from './MarkdownContainerBlocks.ts';
import { createIssue } from './MarkdownStandardsTypes.ts';
import type { FenceState, StandardIssue } from './MarkdownStandardsTypes.ts';

const TABLE_SEP_RE = /^\s*\|[\s:|-]+\|\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const GFM_ALERT_RE = /^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const STRUCTURAL_LINE_RE = /^(?: {0,3}#{1,6}(?:\s|$)| {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|={2,}|-{2,})\s*$|\s*\|| {0,3}\[[^\]]+\]:)/;
const BLOCK_HTML_RE = /^\s*(?:<!--|<\/|<(?:details|summary|div|table|pre|p|br|hr|img|picture|source|figure|figcaption|blockquote|ul|ol|li|h[1-6]|section|article|header|footer|nav|aside|dl|dt|dd)(?=[\s/>]|$))/i;
const UNWRAP_HINT = 'unwrap onto one line with wide-md.';

type ProseKind = 'none' | 'prose' | 'list' | 'blockquote';
type OpenProseKind = Exclude<ProseKind, 'none'>;
type FenceEnding = 'closed' | 'unclosed';
type FenceBlock = Readonly<{
  readonly fence: FenceState;
  readonly ending: FenceEnding;
  readonly reportLine: number;
  readonly captionFrom: number;
  readonly captionDepth: number;
}>;

const INDENTED_CONTINUATION: Readonly<Record<OpenProseKind, string>> = {
  list: 'Wrapped multi-line list item',
  blockquote: 'Wrapped lazy blockquote continuation',
  prose: 'Wrapped multi-line paragraph',
};
const FLUSH_CONTINUATION: Readonly<Record<OpenProseKind, string>> = {
  list: 'Wrapped lazy list-item continuation',
  blockquote: 'Wrapped lazy blockquote continuation',
  prose: 'Wrapped multi-line paragraph',
};

function hasHardBreak(line: string): boolean {
  return /(?: {2}|\\)$/.test(line);
}

function isNonProseCore(text: string): boolean {
  return text.trim() === '' || STRUCTURAL_LINE_RE.test(text) || BLOCK_HTML_RE.test(text);
}

function isParagraphText(text: string): boolean {
  return !LIST_ITEM_RE.test(text) && stripQuotes(text).depth === 0 && !isNonProseCore(text);
}

export function checkUnwrappedProse(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let commentDepth: number | null = null;
  let prevKind: ProseKind = 'none';
  let prevQuoteDepth = 0;
  let prevHardBreak = false;

  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null && leavesFenceContainer(line, fence)) { fence = null; }
    if (fence !== null) {
      if (isClosingFence(line, fence)) { fence = null; }
      prevKind = 'none';
      continue;
    }
    if (commentDepth !== null && leavesQuote(line, commentDepth)) { commentDepth = null; }
    if (commentDepth !== null) {
      if (endsComment(line)) { commentDepth = null; }
      prevKind = 'none';
      continue;
    }
    const comment = startComment(line);
    if (comment !== null) {
      if (comment.kind === 'open') { commentDepth = comment.quoteDepth; }
      prevKind = 'none';
      continue;
    }
    const opened = openFence(lines, i);
    if (opened !== null) {
      fence = opened;
      prevKind = 'none';
      continue;
    }
    if (line.trim() === '') {
      prevKind = 'none';
      prevHardBreak = false;
      continue;
    }
    const quoted = stripQuotes(line);
    if (quoted.depth > 0) {
      const inner = quoted.rest;
      if (GFM_ALERT_RE.test(inner) || LIST_ITEM_RE.test(inner) || isNonProseCore(inner)) {
        prevKind = 'none';
        prevHardBreak = false;
        continue;
      }
      if (prevKind === 'blockquote' && prevQuoteDepth === quoted.depth && !prevHardBreak) {
        issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', `Wrapped multi-line blockquote paragraph; ${UNWRAP_HINT}`));
      }
      prevKind = 'blockquote';
      prevQuoteDepth = quoted.depth;
      prevHardBreak = hasHardBreak(inner);
      continue;
    }
    if (LIST_ITEM_RE.test(line)) {
      prevKind = 'list';
      prevHardBreak = hasHardBreak(line);
      continue;
    }
    if (/^(?: +|\t)/.test(line)) {
      // Indented code cannot interrupt a paragraph, so indented text that
      // directly follows prose continues that paragraph.
      if (prevKind !== 'none' && isParagraphText(line.trimStart())) {
        if (!prevHardBreak) {
          issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', `${INDENTED_CONTINUATION[prevKind]}; ${UNWRAP_HINT}`));
        }
        prevHardBreak = hasHardBreak(line);
        continue;
      }
      prevKind = 'none';
      prevHardBreak = false;
      continue;
    }
    if (isNonProseCore(line)) {
      prevKind = 'none';
      prevHardBreak = false;
      continue;
    }
    if (prevKind !== 'none' && !prevHardBreak) {
      issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', `${FLUSH_CONTINUATION[prevKind]}; ${UNWRAP_HINT}`));
    }
    prevKind = 'prose';
    prevHardBreak = hasHardBreak(line);
  }
  return issues;
}

export function checkShellPrompts(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let commentDepth: number | null = null;
  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null && leavesFenceContainer(line, fence)) { fence = null; }
    if (fence !== null) {
      if (isClosingFence(line, fence)) { fence = null; continue; }
      if (fence.lang !== 'bash' && fence.lang !== 'sh') { continue; }
      const stripped = stripExactQuotes(line, fence.quoteDepth) ?? line;
      if (/^\s*\$\s/.test(stripped)) {
        issues.push(createIssue(filePath, i + 1, 'shell-prompt', `Copyable ${fence.lang} block must not contain a '$ ' prompt; use 'console' for transcripts.`));
      }
      continue;
    }
    if (commentDepth !== null && leavesQuote(line, commentDepth)) { commentDepth = null; }
    if (commentDepth !== null) { if (endsComment(line)) { commentDepth = null; } continue; }
    const comment = startComment(line);
    if (comment !== null) { if (comment.kind === 'open') { commentDepth = comment.quoteDepth; } continue; }
    fence = openFence(lines, i);
  }
  return issues;
}

function nextCaptionLine(lines: readonly string[], startIndex: number, quoteDepth: number): string | null {
  let inComment = false;
  for (let i = startIndex; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    const stripped = quoteDepth > 0 ? stripExactQuotes(raw, quoteDepth) : raw;
    if (stripped === null) {
      return null;
    }
    const trimmed = stripped.trim();
    if (inComment) {
      if (endsComment(trimmed)) { inComment = false; }
      continue;
    }
    if (trimmed.startsWith('<!--')) {
      if (!endsComment(trimmed)) { inComment = true; }
      continue;
    }
    if (trimmed !== '') {
      return trimmed;
    }
  }
  return null;
}

function verifyTableCaption(
  filePath: string,
  lines: readonly string[],
  endLine: number,
  quoteDepth: number,
  issues: StandardIssue[],
): void {
  const next = nextCaptionLine(lines, endLine, quoteDepth);
  if (next === null || !/^_Table\b.+_$/.test(next)) {
    issues.push(createIssue(filePath, endLine, 'missing-caption', 'Missing italicized caption (_Table ..._) after table.'));
  }
}

function captionKind(fence: FenceState): 'Figure' | 'Listing' {
  return fence.lang === 'mermaid' ? 'Figure' : 'Listing';
}

function fileEndedInFence(filePath: string, fence: FenceState, openLine: number): StandardIssue {
  const message = `Close the unclosed ${fence.lang || 'code'} block: its fence is still open at the end of the file. Then add an italicized caption (_${captionKind(fence)} ..._) after it.`;
  return createIssue(filePath, openLine, 'missing-caption', message);
}

function verifyFenceCaption(filePath: string, lines: readonly string[], block: FenceBlock, issues: StandardIssue[]): void {
  const kind = captionKind(block.fence);
  const pattern = kind === 'Figure' ? /^_Figure\b.+_$/ : /^_Listing\b.+_$/;
  const next = nextCaptionLine(lines, block.captionFrom, block.captionDepth);
  if (next === null || !pattern.test(next)) {
    const name = `${block.ending === 'unclosed' ? 'unclosed ' : ''}${block.fence.lang || 'code'}`;
    issues.push(createIssue(filePath, block.reportLine, 'missing-caption', `Missing italicized caption (_${kind} ..._) after ${name} block.`));
  }
}

export function checkCaptions(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let fenceStart = 0;
  let commentDepth: number | null = null;
  let inTable = false;
  let tableHasSep = false;
  let tableQuoteDepth = 0;

  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null && leavesFenceContainer(line, fence)) {
      // The blockquote or list item ended, and the code block ended with it. A
      // caption can follow at the quote depth of the line that ended them.
      const captionDepth = stripQuotes(line).depth;
      verifyFenceCaption(filePath, lines, { fence, ending: 'unclosed', reportLine: i, captionFrom: i, captionDepth }, issues);
      fence = null;
    }
    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        verifyFenceCaption(filePath, lines, { fence, ending: 'closed', reportLine: i + 1, captionFrom: i + 1, captionDepth: fence.quoteDepth }, issues);
        fence = null;
      }
      continue;
    }
    if (commentDepth !== null && leavesQuote(line, commentDepth)) { commentDepth = null; }
    if (commentDepth !== null) {
      if (endsComment(line)) { commentDepth = null; }
      continue;
    }
    const comment = startComment(line);
    if (comment !== null) {
      if (inTable) {
        if (tableHasSep) { verifyTableCaption(filePath, lines, i, tableQuoteDepth, issues); }
        inTable = false;
        tableHasSep = false;
      }
      if (comment.kind === 'open') { commentDepth = comment.quoteDepth; }
      continue;
    }
    const opened = openFence(lines, i);
    if (opened !== null) {
      if (inTable && tableHasSep) { verifyTableCaption(filePath, lines, i, tableQuoteDepth, issues); }
      inTable = false;
      tableHasSep = false;
      fence = opened;
      fenceStart = i;
      continue;
    }
    const quoted = stripQuotes(line);
    if (/^\s*\|/.test(quoted.rest) && (!inTable || quoted.depth === tableQuoteDepth)) {
      if (!inTable) { tableQuoteDepth = quoted.depth; }
      inTable = true;
      if (TABLE_SEP_RE.test(quoted.rest)) { tableHasSep = true; }
      continue;
    }
    if (inTable) {
      if (tableHasSep) { verifyTableCaption(filePath, lines, i, tableQuoteDepth, issues); }
      inTable = false;
      tableHasSep = false;
    }
  }
  if (inTable && tableHasSep) { verifyTableCaption(filePath, lines, lines.length, tableQuoteDepth, issues); }
  if (fence !== null) {
    // The file ended inside the code block, so no caption can follow it.
    issues.push(fileEndedInFence(filePath, fence, fenceStart + 1));
  }
  return issues;
}
