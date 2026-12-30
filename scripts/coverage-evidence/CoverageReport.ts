// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

import CoveredFile, { type CoveredArm, type CoveredBranch, type CoveredStatement } from './CoveredFile.ts';
import SourceRange from './SourceRange.ts';

const count = z.number().int().nonnegative();
const position = z.object({ line: count, column: count });
/** The converter gives a range that ends with its line an infinite column, which JSON writes as null. */
const range = z.object({
  start: position,
  end: z.object({ line: count, column: count.nullable().transform((column) => column ?? Number.POSITIVE_INFINITY) }),
}).transform(({ start, end }) => new SourceRange(start, end));
/** An arm without code of its own, such as a missing `else`, has empty positions. */
const armRange = z.union([range, z.object({ start: z.strictObject({}), end: z.strictObject({}) }).transform(() => null)]);
const reportSchema = z.record(z.string(), z.object({
  path: z.string().min(1),
  statementMap: z.record(z.string(), range),
  s: z.record(z.string(), count),
  branchMap: z.record(z.string(), z.object({ type: z.string(), loc: range, locations: z.array(armRange) })),
  // `armOf` refuses a count below zero, except for an arm without code of its own.
  b: z.record(z.string(), z.array(z.number().int())),
}));

/** One file of the report before its path is made repository-relative. */
type ReportedFile = {
  readonly path: string;
  readonly statements: readonly CoveredStatement[];
  readonly branches: readonly CoveredBranch[];
};

/** How many report paths fit one candidate root, and the first of them. */
type RootFit = { readonly firstPath: string; readonly count: number };

/**
 * The Istanbul JSON report (`coverage-final.json`) of a coverage run. Unlike the Clover report, it
 * holds the range of each statement and branch arm, so a change on a later line of one is visible.
 *
 * Report paths are absolute on the machine that measured them, and the report does not record the
 * measured directory. The report root is the prefix that turns the most report paths into
 * paths that the measured head tracks, so no single file decides it.
 */
export default class CoverageReport {
  private readonly files: ReadonlyMap<string, CoveredFile>;

  private constructor(files: ReadonlyMap<string, CoveredFile>) {
    this.files = files;
    Object.freeze(this);
  }

  static fromJson(json: string, trackedPaths: ReadonlySet<string>): CoverageReport {
    const reported = Object.values(reportSchema.parse(JSON.parse(json))).map((file) => reportedFile(file));
    const [first] = reported;
    if (first === undefined) throw new Error('coverage-report: the report has no files');
    const root = CoverageReport.root(reported.map(({ path }) => path), trackedPaths);
    if (root === null) throw new Error(`coverage-report: no tracked path for ${first.path}`);
    return new CoverageReport(CoverageReport.rooted(reported, root, trackedPaths));
  }

  /** The report file for the repository-relative `path`, or null when the report does not include it. */
  fileFor(path: string): CoveredFile | null {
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
  ): ReadonlyMap<string, CoveredFile> {
    const files = new Map<string, CoveredFile>();
    for (const { path, statements, branches } of reported) {
      if (!path.startsWith(root)) {
        if (candidateRoots(path, trackedPaths).length === 0) continue;
        throw new Error(`coverage-report: ${path} is outside the report root ${root}`);
      }
      const file = new CoveredFile(path.slice(root.length), statements, branches);
      if (files.has(file.path)) throw new Error(`coverage-report: duplicate file ${file.path}`);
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
    if (nested) throw new Error(`coverage-report: ambiguous root for ${firstPath}`);
    return root;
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

function reportedFile(file: z.infer<typeof reportSchema>[string]): ReportedFile {
  const statements = Object.entries(file.statementMap).map(([id, statement]) => ({ range: statement, hits: hitsOf(file.s[id], file.path) }));
  const branches = Object.entries(file.branchMap).map(([id, { type, loc, locations }]) => {
    const hits = file.b[id];
    if (hits?.length !== locations.length) throw new Error(`coverage-report: branch without counts in ${file.path}`);
    return { type, range: loc, arms: locations.map((arm, index) => armOf(arm, hitsOf(hits[index], file.path), file.path)) };
  });
  return { path: file.path, statements, branches };
}

/**
 * The converter computes the count of a missing `else`: the count of the `if` minus the count of
 * its body. V8 can count the `if` too low, so only this difference can be below zero.
 */
function armOf(range: SourceRange | null, hits: number, path: string): CoveredArm {
  if (range !== null && hits < 0) throw new Error(`coverage-report: branch arm with a count below zero in ${path}`);
  return { range, hits };
}

function hitsOf(hits: number | undefined, path: string): number {
  if (hits === undefined) throw new Error(`coverage-report: statement without a count in ${path}`);
  return hits;
}
