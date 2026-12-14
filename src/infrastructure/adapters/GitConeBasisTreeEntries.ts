import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeOwnedReferenceMark from '../../domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../domain/services/cone/ConeRoot.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../domain/services/state/DerivedBasisAdmissionEpoch.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

/** Where a basis tree was found: the ref that names it and its lane. */
export type BasisLocation = Readonly<{ readonly ref: string; readonly lane: string }>;

/** Pre-admission layout-7 geometry header (triggers `DerivedBasisRebuildRequiredError`). */
export const CONE_TRIE_GEOMETRY = 'git-warp cone record trie\nlayout 7: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'selection directories in content-defined leaves of 16 entries on average under a root\n';

/** Current layout-7 marker with active add-dot ownership admission epoch. */
export const CONE_TRIE_LAYOUT = `${CONE_TRIE_GEOMETRY}admission ${DERIVED_BASIS_ADMISSION_EPOCH}\n`;

/** The records root a basis tree names, or the empty root before anything is folded; any other object kind is corruption. */
export function recordsRoot(entry: GitTreeObjectEntry | undefined, at: BasisLocation): ConeRoot {
  if (entry === undefined) {
    return ConeRoot.empty();
  }
  if (entry.type !== 'tree') {
    throw new ConeRecordError(`Cone basis tree at ${at.ref} names a records entry of type ${entry.type}, not a tree`, {
      code: 'E_CONE_RECORD_CORRUPT', context: { lane: at.lane, ref: at.ref, type: entry.type, oid: entry.oid },
    });
  }
  return ConeRoot.at(entry.oid);
}

/** The owned-reference mark a basis tree names: held when the mark blob is present; any other object kind is corruption. */
export function ownedReferenceMark(entry: GitTreeObjectEntry | undefined, at: BasisLocation): ConeOwnedReferenceMark {
  if (entry === undefined) {
    return ConeOwnedReferenceMark.NONE;
  }
  if (entry.type !== 'blob') {
    throw new ConeRecordError(`Cone basis tree at ${at.ref} names an owned-references entry of type ${entry.type}, not a blob`, {
      code: 'E_CONE_RECORD_CORRUPT', context: { lane: at.lane, ref: at.ref, type: entry.type, oid: entry.oid },
    });
  }
  return ConeOwnedReferenceMark.HELD;
}

/** Builds the typed refusal for an unrecognized or missing layout marker blob. */
export function layoutUnsupported(head: BasisLocation, marker: string | null): ConeRecordError {
  return new ConeRecordError(
    `Cone basis head ${head.ref} uses a record trie layout this version does not read; `
    + 'rebuild it explicitly from the writer chains to preserve the prior basis',
    { code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: head.lane, ref: head.ref, layout: marker ?? '(unmarked)' } },
  );
}
