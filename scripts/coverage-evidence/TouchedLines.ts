// SPDX-License-Identifier: Apache-2.0

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
const NEW_FILE_HEADER = '+++ ';
const HEAD_SIDE_PREFIX = 'b/';
const DELETED_FILE = '/dev/null';
const NO_NEWLINE_MARKER = '\\';
const PATH_END_MARK = '\t';
/** A hunk header that omits a count means one line. */
const OMITTED_COUNT = 1;

/** The parser state inside one hunk: the lines that its header still promises. */
type OpenHunk = { readonly path: string; oldLeft: number; newLeft: number; next: number };
/** The parser state between lines. `path` is null before a file's `+++` header. */
type ReadState = { readonly files: Map<string, number[]>; path: string | null; hunk: OpenHunk | null };

/**
 * The head-side line numbers that a diff adds or changes, by repository-relative path.
 *
 * The input is `git diff -U0 --src-prefix=a/ --dst-prefix=b/`. With zero context, every
 * `+` line of a hunk is a touched line. A pure deletion, a deleted file, and a binary
 * change touch no head-side line.
 */
export default class TouchedLines {
  private readonly files: ReadonlyMap<string, readonly number[]>;

  private constructor(files: ReadonlyMap<string, readonly number[]>) {
    this.files = files;
    Object.freeze(this);
  }

  static fromUnifiedDiff(diff: string): TouchedLines {
    const state: ReadState = { files: new Map(), path: null, hunk: null };
    for (const line of diff.split('\n')) TouchedLines.read(state, line);
    if (state.hunk !== null) throw new Error('touched-lines: hunk ended early');
    return new TouchedLines(new Map([...state.files].map(([file, lines]) => [file, Object.freeze([...lines])])));
  }

  /** Every path with at least one touched line, sorted. */
  paths(): readonly string[] {
    return [...this.files.keys()].sort();
  }

  /** The touched head-side line numbers of `path`, ascending. */
  linesOf(path: string): readonly number[] {
    return this.files.get(path) ?? [];
  }

  private static read(state: ReadState, line: string): void {
    if (state.hunk !== null) {
      state.hunk = TouchedLines.consume(state.hunk, line, state.files);
      return;
    }
    TouchedLines.readHeader(state, line);
  }

  private static readHeader(state: ReadState, line: string): void {
    if (line.startsWith(NEW_FILE_HEADER)) state.path = TouchedLines.headPath(line.slice(NEW_FILE_HEADER.length));
    else if (line.startsWith('diff ')) state.path = null;
    else if (line.startsWith('@@ ')) state.hunk = TouchedLines.open(state.path, line);
  }

  private static headPath(header: string): string {
    // Git ends the header with a TAB when the path has a space, for GNU patch.
    const text = header.endsWith(PATH_END_MARK) ? header.slice(0, -PATH_END_MARK.length) : header;
    if (text.startsWith('"')) throw new Error(`touched-lines: quoted path ${text}`);
    if (text === DELETED_FILE) return DELETED_FILE;
    if (!text.startsWith(HEAD_SIDE_PREFIX)) throw new Error(`touched-lines: unexpected file header ${text}`);
    return text.slice(HEAD_SIDE_PREFIX.length);
  }

  private static open(path: string | null, header: string): OpenHunk | null {
    const match = HUNK_HEADER.exec(header);
    if (match === null) throw new Error(`touched-lines: invalid hunk header ${header}`);
    if (path === null) throw new Error('touched-lines: hunk without a file');
    const hunk = { path, oldLeft: hunkCount(match[1]), newLeft: hunkCount(match[3]), next: Number(match[2]) };
    return TouchedLines.isOpen(hunk) ? hunk : null;
  }

  /** Reads one line inside a hunk; returns the hunk while it still promises lines. */
  private static consume(hunk: OpenHunk, line: string, files: Map<string, number[]>): OpenHunk | null {
    if (line.startsWith(NO_NEWLINE_MARKER)) return hunk;
    if (TouchedLines.takesOldLine(hunk, line)) hunk.oldLeft -= 1;
    else if (TouchedLines.takesNewLine(hunk, line)) TouchedLines.record(hunk, files);
    else throw hunkError(line);
    return TouchedLines.isOpen(hunk) ? hunk : null;
  }

  private static takesOldLine(hunk: OpenHunk, line: string): boolean {
    return line.startsWith('-') && hunk.oldLeft > 0;
  }

  private static takesNewLine(hunk: OpenHunk, line: string): boolean {
    return line.startsWith('+') && hunk.newLeft > 0;
  }

  private static record(hunk: OpenHunk, files: Map<string, number[]>): void {
    if (hunk.path === DELETED_FILE) throw new Error('touched-lines: added line in a deleted file');
    const lines = files.get(hunk.path) ?? [];
    lines.push(hunk.next);
    files.set(hunk.path, lines);
    hunk.next += 1;
    hunk.newLeft -= 1;
  }

  private static isOpen(hunk: OpenHunk): boolean {
    return hunk.oldLeft > 0 || hunk.newLeft > 0;
  }
}

function hunkCount(text: string | undefined): number {
  return text === undefined ? OMITTED_COUNT : Number(text);
}

function hunkError(line: string): Error {
  return new Error(line === '' ? 'touched-lines: hunk ended early' : `touched-lines: unexpected line in hunk ${line}`);
}
