import { describe, expect, it } from 'vitest';

import TouchedLines from '../../../../scripts/coverage-evidence/TouchedLines.ts';

// Oracle: AGENTS.md "Refactor Gates". A touched line is a line that the diff adds or
// changes on the head side of `git diff -U0 <merge-base> <head>`.

const DIFF = [
  'diff --git a/src/domain/Value.ts b/src/domain/Value.ts',
  'index 1111111..2222222 100644',
  '--- a/src/domain/Value.ts',
  '+++ b/src/domain/Value.ts',
  '@@ -3 +3 @@ export class Value {',
  '-  old();',
  '+  replaced();',
  '@@ -10,0 +11,2 @@ export class Value {',
  '+  added();',
  '+++ b/looks-like-a-header-but-is-content',
  '@@ -20,2 +21,0 @@ export class Value {',
  '-  removedOne();',
  '-  removedTwo();',
  'diff --git a/src/domain/Gone.ts b/src/domain/Gone.ts',
  'deleted file mode 100644',
  '--- a/src/domain/Gone.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-export const gone = 1;',
  '-export const alsoGone = 2;',
  'diff --git a/src/domain/New.ts b/src/domain/New.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/domain/New.ts',
  '@@ -0,0 +1,3 @@',
  '+export const one = 1;',
  '+export const two = 2;',
  '+export const three = 3;',
  '\\ No newline at end of file',
  'diff --git a/docs/image.png b/docs/image.png',
  'Binary files a/docs/image.png and b/docs/image.png differ',
  '',
].join('\n');

describe('TouchedLines from a zero-context unified diff', () => {
  it('records the head-side line numbers of each added or changed line', () => {
    const touched = TouchedLines.fromUnifiedDiff(DIFF);

    expect(touched.paths()).toEqual(['src/domain/New.ts', 'src/domain/Value.ts']);
    expect(touched.linesOf('src/domain/Value.ts')).toEqual([3, 11, 12]);
    expect(touched.linesOf('src/domain/New.ts')).toEqual([1, 2, 3]);
  });

  it('records no lines for a deleted file, a pure deletion, or a binary change', () => {
    const touched = TouchedLines.fromUnifiedDiff(DIFF);

    expect(touched.linesOf('src/domain/Gone.ts')).toEqual([]);
    expect(touched.linesOf('docs/image.png')).toEqual([]);
  });

  it('reads an empty diff as no touched files', () => {
    expect(TouchedLines.fromUnifiedDiff('').paths()).toEqual([]);
  });

  it('refuses a hunk whose lines do not match its header', () => {
    const truncated = ['+++ b/src/a.ts', '@@ -1 +1,2 @@', '+only one line'].join('\n');
    const stray = ['+++ b/src/a.ts', '@@ -1 +1 @@', ' context is not allowed with -U0'].join('\n');

    expect(() => TouchedLines.fromUnifiedDiff(truncated)).toThrow('touched-lines: hunk ended early');
    expect(() => TouchedLines.fromUnifiedDiff(stray)).toThrow('touched-lines: unexpected line in hunk');
  });

  // Oracle: review finding F-9. A renamed file's touched lines belong to its head-side path.
  it('records the touched lines of a renamed file under its new path', () => {
    const renamed = [
      'diff --git a/src/domain/Old.ts b/src/domain/New.ts',
      'similarity index 90%',
      'rename from src/domain/Old.ts',
      'rename to src/domain/New.ts',
      'index 1111111..2222222 100644',
      '--- a/src/domain/Old.ts',
      '+++ b/src/domain/New.ts',
      '@@ -4 +4 @@',
      '-  old();',
      '+  renamed();',
      'diff --git a/src/domain/Moved.ts b/src/domain/Elsewhere.ts',
      'similarity index 100%',
      'rename from src/domain/Moved.ts',
      'rename to src/domain/Elsewhere.ts',
      '',
    ].join('\n');
    const touched = TouchedLines.fromUnifiedDiff(renamed);

    expect(touched.paths()).toEqual(['src/domain/New.ts']);
    expect(touched.linesOf('src/domain/New.ts')).toEqual([4]);
  });

  // Oracle: review finding F-7. Git ends a `---`/`+++` header with a TAB when the path has a space.
  it('drops the TAB that git appends to the header of a path with a space', () => {
    const spaced = [
      'diff --git a/docs/with space.md b/docs/with space.md',
      '--- a/docs/with space.md\t',
      '+++ b/docs/with space.md\t',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');

    expect(TouchedLines.fromUnifiedDiff(spaced).paths()).toEqual(['docs/with space.md']);
  });

  it('reads a no-newline marker inside a hunk and an empty hunk', () => {
    const marked = ['+++ b/src/a.ts', '@@ -1 +1 @@', '-old', '\\ No newline at end of file', '+new', '@@ -0,0 +0,0 @@', ''].join('\n');

    expect(TouchedLines.fromUnifiedDiff(marked).linesOf('src/a.ts')).toEqual([1]);
  });

  it('refuses an unexpected file header, an invalid hunk header, and an added line in a deleted file', () => {
    expect(() => TouchedLines.fromUnifiedDiff('+++ c/src/a.ts')).toThrow('touched-lines: unexpected file header c/src/a.ts');
    expect(() => TouchedLines.fromUnifiedDiff('+++ b/src/a.ts\n@@ bogus @@')).toThrow('touched-lines: invalid hunk header @@ bogus @@');
    expect(() => TouchedLines.fromUnifiedDiff('+++ /dev/null\n@@ -1 +1 @@\n-x\n+y')).toThrow('touched-lines: added line in a deleted file');
  });

  it('refuses an empty line inside a hunk as a hunk that ended early', () => {
    expect(() => TouchedLines.fromUnifiedDiff('+++ b/src/a.ts\n@@ -0,0 +1,2 @@\n+one\n\n+two')).toThrow('touched-lines: hunk ended early');
  });

  it('refuses a hunk before any file header and a quoted path', () => {
    expect(() => TouchedLines.fromUnifiedDiff('@@ -0,0 +1 @@\n+x')).toThrow('touched-lines: hunk without a file');
    expect(() => TouchedLines.fromUnifiedDiff('+++ "b/src/odd\\tname.ts"')).toThrow('touched-lines: quoted path');
  });
});
