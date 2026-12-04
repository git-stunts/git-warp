import { describe, expect, it } from 'vitest';
import OpticEdgeReading from '../../../src/domain/api/OpticEdgeReading.ts';
import OpticReading from '../../../src/domain/api/OpticReading.ts';
import { edgeReadingOf, nodeReadingOf } from '../../helpers/opticAnswers.ts';

/** The answer narrowers return the same reading of their kind and refuse the other kind by name. */
const NODE = new OpticReading({ subject: 'a', key: null, present: true, value: null });
const EDGE = new OpticEdgeReading({ from: 'a', to: 'b', label: 'links', present: true, plurality: [] });

describe('optic answer narrowers', () => {
  it('nodeReadingOf returns a node reading unchanged and refuses an edge reading', () => {
    expect(nodeReadingOf(NODE)).toBe(NODE);
    expect(() => nodeReadingOf(EDGE)).toThrow(new TypeError('Expected an OpticReading, got OpticEdgeReading'));
  });

  it('edgeReadingOf returns an edge reading unchanged and refuses a node reading', () => {
    expect(edgeReadingOf(EDGE)).toBe(EDGE);
    expect(() => edgeReadingOf(NODE)).toThrow(new TypeError('Expected an OpticEdgeReading, got OpticReading'));
  });
});
