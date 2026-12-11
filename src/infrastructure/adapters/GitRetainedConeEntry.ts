import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

const RETAINED_SEQUENCE_DIGITS = 12;

export type RetainedEntry = { readonly sequence: number; readonly revision: string };

export function retainedName(sequence: number, revision: string): string {
  return `${String(sequence).padStart(RETAINED_SEQUENCE_DIGITS, '0')}-${revision}`;
}

/** A retained entry named `<sequence>-<tree id>` and naming that tree, or a corrupt-store failure. */
export function retainedEntry(entry: GitTreeObjectEntry): RetainedEntry {
  const separator = entry.name.indexOf('-');
  const sequence = Number(entry.name.slice(0, separator));
  const wellFormed = separator === RETAINED_SEQUENCE_DIGITS && Number.isSafeInteger(sequence)
    && entry.name.slice(separator + 1) === entry.oid && entry.type === 'tree';
  if (!wellFormed) {
    throw new ConeRecordError('Retained cone basis entry is malformed', { code: 'E_CONE_RECORD_CORRUPT', context: { name: entry.name } });
  }
  return { sequence, revision: entry.oid };
}
