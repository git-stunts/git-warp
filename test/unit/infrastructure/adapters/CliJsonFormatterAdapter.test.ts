import { describe, expect, it } from 'vitest';
import CliJsonFormatterAdapter from '../../../../scripts/migrations/v17.0.0/CliJsonFormatterAdapter.ts';

describe('CliJsonFormatterAdapter', () => {
  it('formats JSON with a trailing newline for CLI output', () => {
    const adapter = new CliJsonFormatterAdapter();

    expect(adapter.format({ dryRun: true, graphCount: 0, graphs: [] })).toBe([
      '{',
      '  "dryRun": true,',
      '  "graphCount": 0,',
      '  "graphs": []',
      '}',
      '',
    ].join('\n'));
  });
});
