import type CoverageCommandOutput from '../../../../scripts/coverage-evidence/CoverageCommandOutput.ts';

/** A `CoverageCommandOutput` that keeps everything written to it. */
export default class OutputDouble implements CoverageCommandOutput {
  text = '';

  write(text: string): boolean {
    this.text += text;
    return true;
  }
}
