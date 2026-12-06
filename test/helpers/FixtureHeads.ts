import { execFileSync } from 'node:child_process';

/** Every head a fixture writes stays in one fast-import process's output, at 41 to 65 bytes a line. */
const OUTPUT_BUFFER_BYTES = 64 * 1024 * 1024;

/**
 * Distinct root commits with fixed metadata for frontier anchor tests (#1197): `head N` with
 * one committer at time 0, so the same number names the same commit in every repository.
 * Numbers run on across one test file, so no two heads it writes are one object.
 */
export default class FixtureHeads {
  #next = 0;

  /** Numbers the next head `sequence`, as a test that needs two clones with equal heads does. */
  restartAt(sequence: number): void {
    this.#next = sequence;
  }

  /** `count` distinct root commits, one fast-import for all, and no ref left behind. */
  write(path: string, count: number): string[] {
    return this.#import(path, count).split('\n');
  }

  /** One root commit. Fast-import prints one mark for the one commit. */
  writeOne(path: string): string {
    return this.#import(path, 1);
  }

  #import(path: string, count: number): string {
    const first = this.#next;
    this.#next += count;
    const commands = Array.from({ length: count }, (_unused, index) => [
      'reset refs/warp-local/fixture-heads', 'commit refs/warp-local/fixture-heads', `mark :${index + 1}`,
      'committer Head <head@example.invalid> 0 +0000', `data <<END\nhead ${first + index}\nEND`, '',
    ].join('\n'));
    const marks = Array.from({ length: count }, (_unused, index) => `get-mark :${index + 1}`);
    const script = `${[...commands, 'reset refs/warp-local/fixture-heads', '', ...marks, 'done'].join('\n')}\n`;
    return execFileSync('git', ['fast-import', '--quiet', '--done'], { cwd: path, encoding: 'utf8', input: script, maxBuffer: OUTPUT_BUFFER_BYTES })
      .trim();
  }
}
