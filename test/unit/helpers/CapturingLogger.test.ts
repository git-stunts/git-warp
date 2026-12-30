import { describe, expect, it } from 'vitest';
import CapturingLogger from '../../helpers/CapturingLogger.ts';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;

describe('CapturingLogger', () => {
  it('keeps every call with its level and fields, also through a child', () => {
    const logger = new CapturingLogger();
    for (const level of LEVELS) {
      logger[level](`${level} heard`, { level });
      logger.child()[level](`${level} without fields`);
    }

    expect(logger.heard).toEqual(LEVELS.flatMap((level) => [
      { level, message: `${level} heard`, fields: { level } },
      { level, message: `${level} without fields`, fields: {} },
    ]));
    expect(logger.warnings).toEqual([['warn heard', { level: 'warn' }], ['warn without fields', {}]]);
  });

  it('throws from each call after it kept the call, when it is told to fail', () => {
    const logger = new CapturingLogger({ fails: true });

    expect(() => { logger.warn('kept'); }).toThrow('the log sink is broken');
    expect(logger.warnings).toEqual([['kept', {}]]);
  });
});
