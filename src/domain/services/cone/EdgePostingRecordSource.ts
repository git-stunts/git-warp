import type ConeRecordKey from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** Reads cone records for an edge posting list at one root (#1437). */
export type EdgePostingRecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;
