import { isMap, isScalar, parseDocument } from 'yaml';
import type { YAMLMap } from 'yaml';
import { createIssue } from './MarkdownStandardsTypes.ts';
import type { StandardIssue } from './MarkdownStandardsTypes.ts';

const ALLOWED_KEYS = new Set([
  'title', 'subtitle', 'summary', 'type', 'audience', 'visibility',
  'status', 'version', 'authors', 'created', 'updated', 'related', 'generated_by',
]);
const ALLOWED_TYPES = new Set(['tutorial', 'how-to', 'reference', 'explanation', 'troubleshooting', 'decision']);
const ALLOWED_VISIBILITIES = new Set(['public', 'internal', 'private']);
const ALLOWED_STATUSES = new Set(['draft', 'accepted', 'superseded']);
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

export function frontmatterEndLine(lines: readonly string[]): number {
  if (lines[0] !== '---') {
    return -1;
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '---') {
      return i;
    }
  }
  return -1;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] ?? 0;
}

export function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_DATETIME_RE.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) {
    return false;
  }
  if (day < 1 || day > daysInMonth(year, month)) {
    return false;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (match[7] !== undefined) {
    const tzHour = Number(match[8]);
    const tzMinute = Number(match[9]);
    if (tzHour > 23 || tzMinute > 59) {
      return false;
    }
  }
  return true;
}

function scalarText(map: YAMLMap, key: string): string | null {
  const node = map.get(key, true);
  return isScalar(node) && typeof node.value === 'string' && node.value.trim() !== '' ? node.value.trim() : null;
}

export function validateFrontmatter(filePath: string, content: string): readonly StandardIssue[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const end = frontmatterEndLine(lines);
  if (end === -1) {
    return [createIssue(filePath, 1, 'frontmatter-missing', 'Missing required house-style YAML frontmatter.')];
  }
  const doc = parseDocument(lines.slice(1, end).join('\n'));
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem !== undefined || !isMap(doc.contents)) {
    return [createIssue(filePath, 1, 'frontmatter-invalid', problem?.message ?? 'Frontmatter must be a YAML mapping.')];
  }
  const map = doc.contents;
  const issues: StandardIssue[] = [];
  for (const pair of map.items) {
    const key = isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : '';
    if (!ALLOWED_KEYS.has(key)) {
      issues.push(createIssue(filePath, 1, 'frontmatter-key', `Disallowed frontmatter key '${key}'.`));
    }
  }
  for (const required of ['title', 'summary']) {
    if (scalarText(map, required) === null) {
      issues.push(createIssue(filePath, 1, 'frontmatter-required', `Frontmatter requires non-empty string '${required}'.`));
    }
  }
  const typeVal = scalarText(map, 'type');
  if (typeVal === null || !ALLOWED_TYPES.has(typeVal)) {
    issues.push(createIssue(filePath, 1, 'frontmatter-type', `Frontmatter 'type' must be one of: ${[...ALLOWED_TYPES].join(', ')}.`));
  }
  const created = scalarText(map, 'created');
  if (created === null || !isValidIsoTimestamp(created)) {
    issues.push(createIssue(filePath, 1, 'frontmatter-created', "Frontmatter 'created' must be a calendar-valid ISO 8601 datetime with timezone offset or 'Z'."));
  }
  if (map.has('updated') && !isValidIsoTimestamp(scalarText(map, 'updated') ?? '')) {
    issues.push(createIssue(filePath, 1, 'frontmatter-updated', "Frontmatter 'updated' must be a calendar-valid ISO 8601 datetime with timezone offset or 'Z'."));
  }
  if (map.has('visibility') && !ALLOWED_VISIBILITIES.has(scalarText(map, 'visibility') ?? '')) {
    issues.push(createIssue(filePath, 1, 'frontmatter-visibility', "Frontmatter 'visibility' must be public, internal, or private."));
  }
  if (map.has('status') && !ALLOWED_STATUSES.has(scalarText(map, 'status') ?? '')) {
    issues.push(createIssue(filePath, 1, 'frontmatter-status', "Frontmatter 'status' must be draft, accepted, or superseded."));
  }
  return issues;
}
