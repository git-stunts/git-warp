import type FoldReading from './FoldReading.ts';
import type EntityAdmission from './EntityAdmission.ts';
import type OpticContentReading from './OpticContentReading.ts';
import type OpticEdgeReading from './OpticEdgeReading.ts';
import type OpticReading from './OpticReading.ts';

/** Answers yielded by an observed read. Narrow by question and runtime class. */
export type OpticAnswer = FoldReading | OpticReading | OpticEdgeReading | OpticContentReading | EntityAdmission;
