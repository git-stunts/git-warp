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

/** How many report paths fit one candidate root, and the first of them. */
type RootFit = { readonly firstPath: string; readonly count: number };

/**
 * A clover coverage report, as the Istanbul clover reporter writes it for Vitest.
 *
 * Executable lines are the `stmt` and `cond` lines. On a `cond` line, `truecount` is the
 * number of covered branches and `falsecount` the number of uncovered branches.
 *
 * Report paths are absolute on the machine that measured them, and clover does not record the
 * measured directory. The report root is the prefix that turns the most report paths into
 * paths that the measured head tracks, so no single file decides it.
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
    const [first] = reported;
    if (first === undefined) throw new Error('clover-report: the report has no files');
    const root = CloverReport.root(reported.map(({ path }) => path), trackedPaths);
    if (root === null) throw new Error(`clover-report: no tracked path for ${first.path}`);
    return new CloverReport(CloverReport.rooted(reported, root, trackedPaths));
  }

  /** The report file for the repository-relative `path`, or null when the report does not include it. */
  fileFor(path: string): CloverFile | null {
    return this.files.get(path) ?? null;
  }

  /**
   * The report files by repository-relative path below `root`. A file outside the root that
   * fits no root is not a repository file, so it is omitted. A file that fits another root
   * could be a repository file from another checkout, so it is refused.
   */
  private static rooted(
    reported: readonly ReportedFile[],
    root: string,
    trackedPaths: ReadonlySet<string>,
  ): ReadonlyMap<string, CloverFile> {
    const files = new Map<string, CloverFile>();
    for (const { path, lines } of reported) {
      if (!path.startsWith(root)) {
        if (candidateRoots(path, trackedPaths).length === 0) continue;
        throw new Error(`clover-report: ${path} is outside the report root ${root}`);
      }
      const file = new CloverFile(path.slice(root.length), lines);
      if (files.has(file.path)) throw new Error(`clover-report: duplicate file ${file.path}`);
      files.set(file.path, file);
    }
    return files;
  }

  /**
   * The candidate root that the most `paths` fit, or null when no path fits any root. Two such
   * roots are ambiguous when one contains the other. Otherwise the first one is returned, and
   * `rooted` refuses the files of the other one.
   */
  private static root(paths: readonly string[], trackedPaths: ReadonlySet<string>): string | null {
    const fits = rootFits(paths, trackedPaths);
    const most = Math.max(...[...fits.values()].map(({ count }) => count));
    const [best, ...rivals] = [...fits].filter(([, { count }]) => count === most);
    if (best === undefined) return null;
    const [root, { firstPath }] = best;
    const nested = rivals.some(([rival]) => rival.startsWith(root) || root.startsWith(rival));
    if (nested) throw new Error(`clover-report: ambiguous root for ${firstPath}`);
    return root;
  }

  private static reported(attributeText: string, body: string): ReportedFile {
    const path = attributes(attributeText).get('path');
    if (path === undefined || path.length === 0) throw new Error('clover-report: file without a path');
    const lines = [...body.matchAll(LINE_ELEMENT)]
      .map((match) => attributes(match[1] ?? ''))
      .filter((entry) => entry.get('type') !== METHOD_LINE)
      .map((entry) => CloverReport.line(entry));
    return { path, lines };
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

/** Every directory prefix of `path` whose remainder the head tracks. */
function candidateRoots(path: string, trackedPaths: ReadonlySet<string>): readonly string[] {
  return ['', ...[...path.matchAll(/\//gu)].map((slash) => path.slice(0, slash.index + 1))]
    .filter((root) => trackedPaths.has(path.slice(root.length)));
}

/** Every candidate root of `paths`, with the first path that fits it and the number that do. */
function rootFits(paths: readonly string[], trackedPaths: ReadonlySet<string>): ReadonlyMap<string, RootFit> {
  const fits = new Map<string, RootFit>();
  for (const path of paths) {
    for (const root of candidateRoots(path, trackedPaths)) {
      const { firstPath, count: earlier } = fits.get(root) ?? { firstPath: path, count: 0 };
      fits.set(root, { firstPath, count: earlier + 1 });
    }
  }
  return fits;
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
