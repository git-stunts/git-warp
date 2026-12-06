import type { OpticAnswer } from '../../src/domain/api/OpticAnswer.ts';
import OpticEdgeReading from '../../src/domain/api/OpticEdgeReading.ts';
import OpticReading from '../../src/domain/api/OpticReading.ts';

/** Narrows an answer to a node or property reading; a test that expects one fails on anything else. */
export function nodeReadingOf(answer: OpticAnswer): OpticReading {
  if (!(answer instanceof OpticReading)) {
    throw new TypeError(`Expected an OpticReading, got ${answer.constructor.name}`);
  }
  return answer;
}

/** Narrows an answer to an edge reading; a test that expects one fails on anything else. */
export function edgeReadingOf(answer: OpticAnswer): OpticEdgeReading {
  if (!(answer instanceof OpticEdgeReading)) {
    throw new TypeError(`Expected an OpticEdgeReading, got ${answer.constructor.name}`);
  }
  return answer;
}
