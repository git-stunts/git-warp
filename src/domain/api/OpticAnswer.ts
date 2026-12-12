import type FoldReading from './FoldReading.ts';
import type EntityAdmission from './EntityAdmission.ts';
import type OpticContentReading from './OpticContentReading.ts';
import type OpticEdgeReading from './OpticEdgeReading.ts';
import type OpticReading from './OpticReading.ts';

/**
 * A node or property question yields OpticReading, an edge question yields OpticEdgeReading,
 * and a content question on either owner yields OpticContentReading. Narrow with instanceof.
 */
export type OpticAnswer = FoldReading | OpticReading | OpticEdgeReading | OpticContentReading | EntityAdmission;
