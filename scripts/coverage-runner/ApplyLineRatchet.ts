import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { raisedLineThreshold } from '../coverage-ratchet.ts';
import { readCoverageLines } from './ReadCoverageSummary.ts';

/**
 * Raises the line threshold in `configurationPath` from a complete run's coverage summary,
 * with the rule of `raisedLineThreshold`. `baseline` is the configuration text from before
 * the run; a configuration that changed since then is refused, not overwritten.
 *
 * Returns the measured percentage when it raised the threshold, or null when the threshold
 * already meets the candidate.
 */
export async function applyLineRatchet(configurationPath: string, baseline: string, summaryPath: string): Promise<number | null> {
  const percentage = await readCoverageLines(summaryPath);
  const candidate = raisedLineThreshold(baseline, percentage);
  if (readFileSync(configurationPath, 'utf8') !== baseline) throw new Error('coverage-ratchet: configuration changed during the run');
  if (candidate === baseline) return null;
  const temporary = `${configurationPath}.coverage-candidate`;
  writeFileSync(temporary, candidate, { flag: 'wx' });
  try {
    renameSync(temporary, configurationPath);
  } catch (replacementError) {
    try {
      unlinkSync(temporary);
    } catch (cleanupError) {
      throw new AggregateError([replacementError, cleanupError], 'coverage-ratchet: replacement and candidate cleanup failed');
    }
    throw replacementError;
  }
  return percentage;
}
