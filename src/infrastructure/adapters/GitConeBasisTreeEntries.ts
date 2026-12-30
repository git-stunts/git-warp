import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import SelectionDirectoryLayout from '../../domain/retained/SelectionDirectoryLayout.ts';
import type ConeBasis from '../../domain/services/cone/ConeBasis.ts';
import ConeOwnedReferenceMark from '../../domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../domain/services/cone/ConeRoot.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { textEncode } from '../../domain/utils/bytes.ts';
import type ConeFrontierCborCodec from './ConeFrontierCborCodec.ts';
import type ConeWitnessCborCodec from './ConeWitnessCborCodec.ts';
import GitFastImportTreeScript from './GitFastImportTreeScript.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

/** Basis-tree entry names shared by reader and writer paths (#1501). */
export const FRONTIER_ENTRY = 'frontier';
export const LAYOUT_ENTRY = 'layout';
export const RECORDS_ENTRY = 'records';
export const OWNED_REFERENCES_ENTRY = 'owned-references';
export const OWNED_REFERENCES_MARK = 'git-warp cone basis\nholds owned graph reference facts\n';
export const WITNESS_ENTRY = 'witness';

/** Where a basis tree was found: the ref that names it and its lane. */
export type BasisLocation = Readonly<{ readonly ref: string; readonly lane: string }>;

/** Layout-11 geometry header without an admission epoch (triggers `DerivedBasisRebuildRequiredError`). */
export const CONE_TRIE_GEOMETRY = 'git-warp cone record trie\nlayout 11: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'radix-4 selection directories with buckets of at most 32 entries and ordered chunk traversal; '
  + 'ordered radix-4 edge posting lists by direction and subject, with and without a label, with buckets of at most 32 entries; '
  + 'property and byte-content presence blocks under one shared directory per OR-Set; '
  + 'overruled clears of each register\n';

/** Current layout-11 marker with active add-dot ownership admission epoch. */
export const CONE_TRIE_LAYOUT = `${CONE_TRIE_GEOMETRY}admission ${DERIVED_BASIS_ADMISSION_EPOCH}\n`;

/** Expected pre-admission geometry and full epoch-stamped layout marker for one adapter configuration. */
export type BasisLayoutMarkers = Readonly<{ readonly geometry: string; readonly layout: string }>;

/** Resolves the expected layout-11 geometry and epoch-stamped marker for the given directory layout. */
export function resolveBasisLayouts(directory?: SelectionDirectoryLayout): BasisLayoutMarkers {
  const capacity = (directory ?? SelectionDirectoryLayout.CURRENT).bucketCapacity;
  if (capacity === SelectionDirectoryLayout.CURRENT.bucketCapacity) {
    return Object.freeze({ geometry: CONE_TRIE_GEOMETRY, layout: CONE_TRIE_LAYOUT });
  }
  const geometry = `${CONE_TRIE_GEOMETRY}fixture capacity ${String(capacity)}\n`;
  return Object.freeze({ geometry, layout: `${geometry}admission ${DERIVED_BASIS_ADMISSION_EPOCH}\n` });
}

/** Validates a decoded layout marker blob against the adapter's expected geometry and admission epoch. */
export function checkBasisLayoutMarker(head: BasisLocation, marker: string, expected: BasisLayoutMarkers): void {
  if (marker === expected.geometry) {
    throw new DerivedBasisRebuildRequiredError(head.ref);
  }
  if (marker !== expected.layout) {
    throw layoutUnsupported(head, marker);
  }
}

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

/** The frontier blob OID a basis tree names; missing or non-blob is corruption. */
export function frontierBlobOid(entry: GitTreeObjectEntry | undefined, at: BasisLocation): string {
  if (entry === undefined) {
    throw new ConeRecordError('Cone basis head has no frontier', {
      code: 'E_CONE_RECORD_CORRUPT', context: { ref: at.ref },
    });
  }
  if (entry.type !== 'blob') {
    throw new ConeRecordError(`Cone basis tree at ${at.ref} names a frontier entry of type ${entry.type}, not a blob`, {
      code: 'E_CONE_RECORD_CORRUPT', context: { lane: at.lane, ref: at.ref, type: entry.type, oid: entry.oid },
    });
  }
  return entry.oid;
}

/**
 * The witness blob OID a basis tree names (#1501):
 * absent triggers `DerivedBasisRebuildRequiredError`; any non-blob entry is corruption.
 */
export function witnessBlobOid(entry: GitTreeObjectEntry | undefined, at: BasisLocation): string {
  if (entry === undefined) {
    throw new DerivedBasisRebuildRequiredError(at.ref);
  }
  if (entry.type !== 'blob') {
    throw new ConeRecordError(`Cone basis tree at ${at.ref} names a witness entry of type ${entry.type}, not a blob`, {
      code: 'E_CONE_RECORD_CORRUPT', context: { lane: at.lane, ref: at.ref, type: entry.type, oid: entry.oid },
    });
  }
  return entry.oid;
}

/** Builds the fast-import script for one basis tree, with its witness blob (#1501). */
export function buildBasisTreeScript(
  basis: ConeBasis,
  options: Readonly<{
    readonly layout: string;
    readonly frontiers: ConeFrontierCborCodec;
    readonly witnesses: ConeWitnessCborCodec;
  }>,
): GitFastImportTreeScript {
  const script = new GitFastImportTreeScript();
  script.write(FRONTIER_ENTRY, options.frontiers.encode(basis.frontier));
  script.write(LAYOUT_ENTRY, textEncode(options.layout));
  if (basis.ownedReferences.holdsOwnedFacts) {
    script.write(OWNED_REFERENCES_ENTRY, textEncode(OWNED_REFERENCES_MARK));
  }
  if (!basis.root.isEmpty()) {
    script.graft(RECORDS_ENTRY, basis.root.revision());
  }
  script.write(WITNESS_ENTRY, options.witnesses.encode(basis.witness));
  return script;
}

/** Builds the typed refusal for an unrecognized or missing layout marker blob. */
export function layoutUnsupported(head: BasisLocation, marker: string | null): ConeRecordError {
  return new ConeRecordError(
    `A cone basis opened through ${head.ref} uses a record trie layout this version does not read. `
    + 'Preserve the existing refs. See the archive-first cone layout recovery procedure in the Operations guide.',
    { code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: head.lane, ref: head.ref, layout: marker ?? '(unmarked)' } },
  );
}
