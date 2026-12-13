import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeOwnedReferenceMark from '../../domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../domain/services/cone/ConeRoot.ts';
import { readGitCasErrorCode } from './GitCasErrorCode.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

const GIT_CAS_TREE_PARSE_ERROR = 'TREE_PARSE_ERROR';

/** Where a basis tree was found: the ref that names it and its lane. */
export type BasisLocation = { readonly ref: string; readonly lane: string };

/** Minimal tree-object reader needed to validate trie directories. */
export type ConeTrieTreeReader = {
  readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]>;
};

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

/**
 * The entries of one tree of the records trie: the records root or any directory below it.
 * git-cas reports an object that is not a tree as `TREE_PARSE_ERROR`, which is corruption.
 */
export async function trieTreeEntries(history: ConeTrieTreeReader, treeOid: string): Promise<readonly GitTreeObjectEntry[]> {
  try {
    return await history.readTreeObjectEntries(treeOid);
  } catch (error) {
    if (readGitCasErrorCode(error) === GIT_CAS_TREE_PARSE_ERROR) {
      throw new ConeRecordError(`Cone records trie tree ${treeOid} is not a tree`, {
        code: 'E_CONE_RECORD_CORRUPT', context: { tree: treeOid },
      });
    }
    throw error;
  }
}

/** Builds the refusal raised when a basis head uses an unsupported trie layout marker. */
export function layoutUnsupported(head: BasisLocation, marker: string | null): ConeRecordError {
  return new ConeRecordError(
    `Cone basis head ${head.ref} uses a record trie layout this version does not read; `
    + 'rebuild it explicitly from the writer chains to preserve the prior basis',
    { code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: head.lane, ref: head.ref, layout: marker ?? '(unmarked)' } },
  );
}
