import type OpticContentReading from './OpticContentReading.ts';
import type OpticEdgeReading from './OpticEdgeReading.ts';
import type OpticReading from './OpticReading.ts';

/**
 * One reading an Optic read emits (#1052). Each question kind has its own reading class: an
 * `OpticReading` answers a node or node property question, and an `OpticEdgeReading` answers an
 * edge question. Narrow it with `instanceof`.
 */
export type OpticAnswer = OpticReading | OpticEdgeReading | OpticContentReading;
