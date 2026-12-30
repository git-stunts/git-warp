import { describe, expect, it } from 'vitest';
import CapturingLogger from '../../helpers/CapturingLogger.ts';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;

describe('CapturingLogger', () => {
  it('keeps every call with its level and fields, also through a child', () => {
    const logger = new CapturingLogger();
    for (const level of LEVELS) {
      logger[level](`${level} heard`, { level });
      logger.child({ graph: 'g' })[level](`${level} from a child`);
      logger[level](`${level} without fields`);
    }

    expect(logger.heard).toEqual(LEVELS.flatMap((level) => [
      { level, message: `${level} heard`, fields: { level } },
      { level, message: `${level} from a child`, fields: { graph: 'g' } },
      { level, message: `${level} without fields`, fields: {} },
    ]));
    expect(logger.warnings).toEqual([
      ['warn heard', { level: 'warn' }], ['warn from a child', { graph: 'g' }], ['warn without fields', {}],
    ]);
  });

  it('merges the context of nested children, and lets the fields of a call override it', () => {
    const logger = new CapturingLogger();
    const child = logger.child({ graph: 'g', attempt: 1 });
    child.child({ attempt: 2, writer: 'w' }).warn('nested', { writer: 'x' });
    child.warn('child', { attempt: 3 });
    child.warn('child again');

    expect(logger.warnings).toEqual([
      ['nested', { graph: 'g', attempt: 2, writer: 'x' }],
      ['child', { graph: 'g', attempt: 3 }],
      ['child again', { graph: 'g', attempt: 1 }],
    ]);
  });

  it('throws from each call after it kept the call, when it is told to fail, also through a child', () => {
    const logger = new CapturingLogger({ fails: true });

    expect(() => { logger.warn('kept'); }).toThrow('the log sink is broken');
    expect(() => { logger.child({ graph: 'g' }).warn('kept by the parent'); }).toThrow('the log sink is broken');
    expect(logger.warnings).toEqual([['kept', {}], ['kept by the parent', { graph: 'g' }]]);
  });
});
