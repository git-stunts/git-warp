import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import runWithScratch from '../../../../scripts/coverage-evidence/ScratchCommand.ts';

// Oracle: git-stunts/git-warp#1297. A coverage evidence command exits 0 when it completes
// and 1 with its message on standard error when it fails, and it leaves no scratch files.

class Collected {
  text = '';
  write(text: string): boolean {
    this.text += text;
    return true;
  }
}

describe('runWithScratch', () => {
  it('returns 0 and removes the scratch directory after the action completes', async () => {
    const errors = new Collected();
    let scratch = '';

    expect(await runWithScratch('scratch-command-', errors, (directory) => { scratch = directory; })).toBe(0);
    expect(scratch).toContain('scratch-command-');
    expect(existsSync(scratch)).toBe(false);
    expect(errors.text).toBe('');
  });

  it('returns 1, writes the message and removes the scratch directory after the action throws', async () => {
    const errors = new Collected();
    let scratch = '';
    const code = await runWithScratch('scratch-command-', errors, async (directory) => {
      scratch = directory;
      await Promise.reject(new Error('coverage-touched: refused'));
    });

    expect(code).toBe(1);
    expect(errors.text).toBe('coverage-touched: refused\n');
    expect(existsSync(scratch)).toBe(false);
  });

  it('writes a thrown value that is not an Error', async () => {
    const errors = new Collected();

    expect(await runWithScratch('scratch-command-', errors, () => {
      throw 'plain refusal';
    })).toBe(1);
    expect(errors.text).toBe('plain refusal\n');
  });
});
