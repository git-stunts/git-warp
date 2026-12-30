/** The statements and branches of one file: `[line, startColumn, endColumn, hits]`, and arms the same way. */
type Span = readonly [line: number, start: number, end: number | null, hits: number];
export type ReportFile = {
  readonly statements?: readonly Span[];
  readonly branches?: readonly { readonly type: string; readonly at: Span; readonly arms: readonly (Span | number)[] }[];
};

const range = ([line, start, end]: Span) => ({ start: { line, column: start }, end: { line, column: end } });

/** A `coverage-final.json` text with the files of `files`, by absolute path. An arm that is a number has no range. */
export default function reportJson(files: Readonly<Record<string, ReportFile>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(files).map(([path, { statements = [], branches = [] }]) => [path, {
    path,
    statementMap: { ...statements.map(range) },
    s: { ...statements.map(([, , , hits]) => hits) },
    fnMap: {},
    f: {},
    branchMap: { ...branches.map(({ type, at, arms }) => ({
      type, loc: range(at), line: at[0],
      locations: arms.map((arm) => (typeof arm === 'number' ? { start: {}, end: {} } : range(arm))),
    })) },
    b: { ...branches.map(({ arms }) => arms.map((arm) => (typeof arm === 'number' ? arm : arm[3]))) },
  }])));
}
