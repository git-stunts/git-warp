import { frontmatterEndLine } from './FrontmatterValidator.ts';
import { createIssue } from './MarkdownStandardsTypes.ts';
import type { FenceState, StandardIssue } from './MarkdownStandardsTypes.ts';

const TABLE_SEP_RE = /^\s*\|[\s:|-]+\|\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const GFM_ALERT_RE = /^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const STRUCTURAL_LINE_RE = /^(?: {0,3}#{1,6}(?:\s|$)| {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|={2,}|-{2,})\s*$|\s*\|| {0,3}\[[^\]]+\]:)/;
const BLOCK_HTML_RE = /^\s*(?:<!--|<\/|<(?:details|summary|div|table|pre|p|br|hr|img|picture|source|figure|figcaption|blockquote|ul|ol|li|h[1-6]|section|article|header|footer|nav|aside|dl|dt|dd)(?=[\s/>]|$))/i;

type StrippedQuote = Readonly<{ readonly depth: number; readonly rest: string }>;
type ProseKind = 'none' | 'prose' | 'list' | 'blockquote';

function stripQuotes(line: string): StrippedQuote {
  let rest = line;
  let depth = 0;
  while (true) {
    const match = /^ {0,3}> ?/.exec(rest);
    if (match === null) {
      return { depth, rest };
    }
    depth += 1;
    rest = rest.slice(match[0].length);
  }
}

function stripExactQuotes(line: string, depth: number): string | null {
  let rest = line;
  for (let i = 0; i < depth; i += 1) {
    const match = /^ {0,3}> ?/.exec(rest);
    if (match === null) {
      return null;
    }
    rest = rest.slice(match[0].length);
  }
  return rest;
}

function hasHardBreak(line: string): boolean {
  return /(?: {2}|\\)$/.test(line);
}

function isNonProseCore(text: string): boolean {
  return text.trim() === '' || STRUCTURAL_LINE_RE.test(text) || BLOCK_HTML_RE.test(text);
}

export function openFence(line: string, allowIndented = true): FenceState | null {
  const { depth, rest } = stripQuotes(line);
  const indentPattern = allowIndented ? /^ *(`{3,}|~{3,})(.*)$/ : /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const match = indentPattern.exec(rest);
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

export function checkUnwrappedProse(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let inComment = false;
  let prevKind: ProseKind = 'none';
  let prevQuoteDepth = 0;
  let prevHardBreak = false;

  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null) {
      if (isClosingFence(line, fence)) { fence = null; }
      prevKind = 'none';
      continue;
    }
    if (inComment) {
      if (line.includes('-->')) { inComment = false; }
      prevKind = 'none';
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      if (!line.includes('-->')) { inComment = true; }
      prevKind = 'none';
      continue;
    }
    const opened = openFence(line, true);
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
        issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', 'Wrapped multi-line blockquote paragraph; unwrap onto one line with wide-md.'));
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
      const trimmed = line.trimStart();
      if (
        prevKind === 'list'
        && !prevHardBreak
        && !LIST_ITEM_RE.test(trimmed)
        && stripQuotes(trimmed).depth === 0
        && !isNonProseCore(trimmed)
      ) {
        issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', 'Wrapped multi-line list item; unwrap onto one line with wide-md.'));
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
      const detail = prevKind === 'list'
        ? 'Wrapped lazy list-item continuation; unwrap onto one line with wide-md.'
        : prevKind === 'blockquote'
          ? 'Wrapped lazy blockquote continuation; unwrap onto one line with wide-md.'
          : 'Wrapped multi-line paragraph; unwrap onto one line with wide-md.';
      issues.push(createIssue(filePath, i + 1, 'unwrapped-prose', detail));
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
  let inComment = false;
  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null) {
      if (isClosingFence(line, fence)) { fence = null; continue; }
      if (fence.lang !== 'bash' && fence.lang !== 'sh') { continue; }
      const stripped = stripExactQuotes(line, fence.quoteDepth) ?? line;
      if (/^\s*\$\s/.test(stripped)) {
        issues.push(createIssue(filePath, i + 1, 'shell-prompt', `Copyable ${fence.lang} block must not contain a '$ ' prompt; use 'console' for transcripts.`));
      }
      continue;
    }
    if (inComment) { if (line.includes('-->')) { inComment = false; } continue; }
    if (/^\s*<!--/.test(line)) { if (!line.includes('-->')) { inComment = true; } continue; }
    fence = openFence(line, true);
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
      if (trimmed.includes('-->')) { inComment = false; }
      continue;
    }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) { inComment = true; }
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

export function checkCaptions(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const issues: StandardIssue[] = [];
  let fence: FenceState | null = null;
  let inComment = false;
  let inTable = false;
  let tableHasSep = false;
  let tableQuoteDepth = 0;

  for (let i = frontmatterEndLine(lines) + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fence !== null) {
      if (isClosingFence(line, fence)) {
        const kind = fence.lang === 'mermaid' ? 'Figure' : 'Listing';
        const next = nextCaptionLine(lines, i + 1, fence.quoteDepth);
        const pattern = kind === 'Figure' ? /^_Figure\b.+_$/ : /^_Listing\b.+_$/;
        if (next === null || !pattern.test(next)) {
          issues.push(createIssue(filePath, i + 1, 'missing-caption', `Missing italicized caption (_${kind} ..._) after ${fence.lang || 'code'} block.`));
        }
        fence = null;
      }
      continue;
    }
    if (inComment) {
      if (line.includes('-->')) { inComment = false; }
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      if (inTable) {
        if (tableHasSep) { verifyTableCaption(filePath, lines, i, tableQuoteDepth, issues); }
        inTable = false;
        tableHasSep = false;
      }
      if (!line.includes('-->')) { inComment = true; }
      continue;
    }
    const opened = openFence(line, true);
    if (opened !== null) {
      if (inTable && tableHasSep) { verifyTableCaption(filePath, lines, i, tableQuoteDepth, issues); }
      inTable = false;
      tableHasSep = false;
      fence = opened;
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
  return issues;
}
