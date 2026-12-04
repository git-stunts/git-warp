// SPDX-License-Identifier: Apache-2.0

import CloverFile from './CloverFile.ts';
import CloverLine from './CloverLine.ts';

const REPORT_SIGNATURE = /^\s*<\?xml[^>]*\?>\s*<coverage\b/u;
const FILE_ELEMENT = /<file\b([^>]*?)(?:\/>|>([\s\S]*?)<\/file>)/gu;
const LINE_ELEMENT = /<line\b([^>]*?)\/>/gu;
const ATTRIBUTE = /([\w-]+)="([^"]*)"/gu;
const COUNT = /^\d+$/u;
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'], ['&apos;', "'"],
]);
/** Istanbul writes a function as a `method` line; it reports a function, not a line. */
const METHOD_LINE = 'method';

/** One `<file>` element before its path is made repository-relative. */
type ReportedFile = { readonly path: string; readonly lines: readonly CloverLine[] };

/**
 * A clover coverage report, as the Istanbul clover reporter writes it for Vitest.
 *
 * Executable lines are the `stmt` and `cond` lines. On a `cond` line, `truecount` is the
 * number of covered branches and `falsecount` the number of uncovered branches.
 *
 * Report paths are absolute on the machine that measured them. The report root is the
 * one prefix that makes the first report path a path that the measured head tracks; every
 * other report path must start with the same root.
 */
export default class CloverReport {
  private readonly files: ReadonlyMap<string, CloverFile>;

  private constructor(files: ReadonlyMap<string, CloverFile>) {
    this.files = files;
    Object.freeze(this);
  }

  static fromXml(xml: string, trackedPaths: ReadonlySet<string>): CloverReport {
    if (!REPORT_SIGNATURE.test(xml)) throw new Error('clover-report: not a clover coverage report');
    const reported = [...xml.matchAll(FILE_ELEMENT)].map((match) => CloverReport.reported(match[1] ?? '', match[2] ?? ''));
    const first = reported[0];
    if (first === undefined) throw new Error('clover-report: the report has no files');
    return new CloverReport(CloverReport.rooted(reported, CloverReport.root(first.path, trackedPaths)));
  }

  /** The report file for the repository-relative `path`, or null when the report does not include it. */
  fileFor(path: string): CloverFile | null {
    return this.files.get(path) ?? null;
  }

  /** The report files by repository-relative path below `root`. */
  private static rooted(reported: readonly ReportedFile[], root: string): ReadonlyMap<string, CloverFile> {
    const files = new Map<string, CloverFile>();
    for (const { path, lines } of reported) {
      if (!path.startsWith(root)) throw new Error(`clover-report: ${path} is outside the report root ${root}`);
      const file = new CloverFile(path.slice(root.length), lines);
      if (files.has(file.path)) throw new Error(`clover-report: duplicate file ${file.path}`);
      files.set(file.path, file);
    }
    return files;
  }

  /** The directory prefix of `path` whose remainder the head tracks; exactly one must exist. */
  private static root(path: string, trackedPaths: ReadonlySet<string>): string {
    const roots = ['', ...[...path.matchAll(/\//gu)].map((slash) => path.slice(0, slash.index + 1))]
      .filter((root) => trackedPaths.has(path.slice(root.length)));
    const [root, ...others] = roots;
    if (root === undefined) throw new Error(`clover-report: no tracked path for ${path}`);
    if (others.length > 0) throw new Error(`clover-report: ambiguous root for ${path}`);
    return root;
  }

  private static reported(attributeText: string, body: string): ReportedFile {
    const lines = [...body.matchAll(LINE_ELEMENT)]
      .map((match) => attributes(match[1] ?? ''))
      .filter((entry) => entry.get('type') !== METHOD_LINE)
      .map((entry) => CloverReport.line(entry));
    return { path: attributes(attributeText).get('path') ?? '', lines };
  }

  private static line(entry: ReadonlyMap<string, string>): CloverLine {
    const type = entry.get('type');
    const counts = { number: count(entry.get('num')), hits: count(entry.get('count')) };
    if (type === 'stmt') return new CloverLine({ ...counts, coveredBranches: 0, totalBranches: 0 });
    if (type !== 'cond') throw new Error('clover-report: invalid line entry');
    const covered = count(entry.get('truecount'));
    return new CloverLine({ ...counts, coveredBranches: covered, totalBranches: covered + count(entry.get('falsecount')) });
  }
}

function attributes(text: string): ReadonlyMap<string, string> {
  return new Map([...text.matchAll(ATTRIBUTE)].map((match) => [match[1] ?? '', decode(match[2] ?? '')]));
}

/** A nonnegative decimal count, or a refusal. */
function count(text: string | undefined): number {
  if (text === undefined || !COUNT.test(text)) throw new Error('clover-report: invalid line entry');
  return Number(text);
}

function decode(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos);/gu, (entity) => ENTITIES.get(entity) ?? entity);
}
