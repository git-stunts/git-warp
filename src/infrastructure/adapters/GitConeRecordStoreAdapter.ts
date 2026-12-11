import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../domain/errors/ConeStoreUnavailableError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import ConeBasis from '../../domain/services/cone/ConeBasis.ts';
import type ConeBasisHead from '../../domain/services/cone/ConeBasisHead.ts';
import ConeOwnedReferenceMark from '../../domain/services/cone/ConeOwnedReferenceMark.ts';
import type { ConeRecord } from '../../domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../domain/services/cone/ConeRecordKey.ts';
import type ConeRecordOverBound from '../../domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordSnapshot from '../../domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../domain/services/cone/ConeRoot.ts';
import StoredConeBasis from '../../domain/services/cone/StoredConeBasis.ts';
import { drawEntropy } from '../../domain/utils/EntropyDraw.ts';
import { hexEncode, textDecode, textEncode } from '../../domain/utils/bytes.ts';
import { buildConeRetainedRef } from '../../domain/utils/ConeRefLayout.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import ConeRecordStorePort, { type ConeRecordWalk, type ConeWitnessFamily } from '../../ports/ConeRecordStorePort.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import ConeFrontierCborCodec from './ConeFrontierCborCodec.ts';
import ConeRecordCborCodec from './ConeRecordCborCodec.ts';
import GitConeRecordTrie from './GitConeRecordTrie.ts';
import { readGitCasErrorCode } from './GitCasErrorCode.ts';
import GitConeStoreHost from './GitConeStoreHost.ts';
import GitFastImportTreeScript from './GitFastImportTreeScript.ts';
import GitFastImportTreeWriter from './GitFastImportTreeWriter.ts';
import { getExitCode, gitDiagnosticText, type GitPlumbing, toGitError } from './gitErrorClassification.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

/** The history surface the trie needs: session-backed object reads, fast-import and ref compare-and-swap. */
export type ConeTrieHistory = {
  readonly plumbing: Pick<GitPlumbing, 'execute'>;
  readBlob(oid: string): Promise<Uint8Array>;
  readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]>;
  readRef(ref: string): Promise<string | null>;
  compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void>;
  deleteRef(ref: string): Promise<void>;
};

const FAMILY_DIRECTORIES = Object.freeze({ node: 'n', edge: 'e', dot: 'd', admission: 'i', selection: 's', reference: 'g' });
const ROOT_DIRECTORIES: ReadonlySet<string> = new Set(Object.values(FAMILY_DIRECTORIES));
const FRONTIER_ENTRY = 'frontier';
const LAYOUT_ENTRY = 'layout';
const RECORDS_ENTRY = 'records';
/**
 * The basis-tree entry that marks a basis whose records hold an owned graph
 * reference fact (#1310). Only its presence is read, so the mark costs no
 * blob read; a basis without owned facts has no such entry.
 */
const OWNED_REFERENCES_ENTRY = 'owned-references';
const OWNED_REFERENCES_MARK = 'git-warp cone basis\nholds owned graph reference facts\n';
/** The git-cas code for an object read as a tree that is not one. */
const GIT_CAS_TREE_PARSE_ERROR = 'TREE_PARSE_ERROR';
/**
 * The trie layout this adapter reads and writes, stored in every basis head.
 * Layout 1 (slice 1, unmarked) used two fixed 256-way levels; layout 2 had
 * the same trie but no entity admission index, so its bases cannot answer an
 * inventory and are refused rather than read as empty; layout 3 records kept
 * no concurrent register writes or lifecycle effects, so their readings would
 * hide plurality; layout 4 bases have no selection blocks (#816), so a
 * selection over them would read every chunk as empty; layout 5 bases keep
 * adjacency pages and node degrees instead of adjacency selection blocks
 * (#816 S2), so a neighbourhood read over them would find no edges. The
 * graph-reference family (`g`, #819) belongs to layout 6 without a further
 * layout number: no release has written a cone trie, and no basis written
 * before the family existed can hold a reference, because no fold wrote a
 * `ReferenceAttach` until then. An absent `g` directory reads as no reference.
 * Layout 6 bases store each selection directory as dense pages of 256 entries
 * (#816 P1) instead of content-defined leaves under a root (#1292), so a read
 * over them would find no directory and read every index as empty.
 * A layout 7 basis can hold the optional `owned-references` mark (#1310).
 * An absent mark reads as no owned fact. A closed fold refuses owned attaches.
 */
export const CONE_TRIE_LAYOUT = 'git-warp cone record trie\nlayout 7: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'selection directories in content-defined leaves of 16 entries on average under a root\n';
/** Captured bases a clone keeps reachable under its retained ref, most recent first to survive. */
export const CONE_RETAINED_BASES = 64;
const RETAINED_DIRECTORY = 'r';
const RETAINED_SEQUENCE_DIGITS = 12;
const RETAIN_ATTEMPTS = 4;
/** `git cat-file -e` exits 1, and prints nothing, only for an object that is not there. */
const ABSENT_OBJECT_EXIT_CODE = 1;

type RetainedEntry = { readonly sequence: number; readonly revision: string };
/** Where a basis tree was found: the ref that names it and its lane. */
type BasisLocation = { readonly ref: string; readonly lane: string };

/**
 * Stores cone records as a Git tree trie (layout 7). The records root holds
 * one directory per family (`n`, `e`, `d`, `i`, `s`, `g`); each is an adaptive 16-way
 * trie on the record key's BLAKE3 route (`GitConeRecordTrie`), with record
 * blobs named by their full route.
 *
 * Reads walk cached tree objects and read blobs through the history's
 * long-lived object session, so they start no Git process. A host or Git
 * process failure beneath any call surfaces as `ConeStoreUnavailableError`
 * (`GitConeStoreHost`); corruption keeps throwing `ConeRecordError`.
 * A write of any number of records, a basis tree and a retained-bases tree
 * are each one `git fast-import` process; untouched subtrees are shared.
 * Each process also leaves a new commit that names its tree, so a later GC
 * keeps a tree that fast-import reused from old garbage until a ref names it
 * (`GitFastImportTreeWriter`, #1127).
 *
 * A basis head (`refs/warp/<lane>/cone/head`, or a strand's
 * `cone/strands/<id>/base` and `cone/strands/<id>/head`) points at a tree of
 * the `frontier` blob, the `layout` marker blob, the `owned-references` mark
 * blob when the records hold an owned graph reference fact (#1310) and, once
 * anything is folded, the `records` trie. A head with another layout or none
 * is refused.
 * `refs/warp/<lane>/cone/retained` points at a tree whose `r/` directory
 * names the last {@link CONE_RETAINED_BASES} captured basis trees, keeping
 * them reachable through `git gc`. All of them are clone-local derived state
 * and never transferred. A ref update that fails because a GC removed the
 * tree it names, before the ref named it, is a `ConeStoreUnavailableError`:
 * nothing was published, and a retry writes the tree again.
 */
export default class GitConeRecordStoreAdapter extends ConeRecordStorePort {
  readonly #history: ConeTrieHistory;
  readonly #records: ConeRecordCborCodec;
  readonly #frontiers: ConeFrontierCborCodec;
  readonly #trie: GitConeRecordTrie;
  readonly #writer: GitFastImportTreeWriter;
  readonly #random: RandomPort;
  /** Layout blobs already read and found to be this adapter's layout. */
  readonly #knownLayouts = new Set<string>();

  constructor(options: { readonly history: ConeTrieHistory; readonly codec: CodecPort; readonly random: RandomPort }) {
    super();
    this.#random = options.random;
    this.#history = new GitConeStoreHost(options.history);
    this.#records = new ConeRecordCborCodec(options.codec);
    this.#frontiers = new ConeFrontierCborCodec(options.codec);
    this.#trie = new GitConeRecordTrie(async (treeOid) => await trieTreeEntries(this.#history, treeOid));
    this.#writer = new GitFastImportTreeWriter({ plumbing: this.#history.plumbing, random: options.random });
  }

  override async pinReadRoot(root: ConeRoot): Promise<() => Promise<void>> {
    const revision = root.revision();
    const ref = `refs/warp-local/read-sessions/${hexEncode(drawEntropy(this.#random, 16))}`;
    await this.#history.compareAndSwapRef(ref, revision, null);
    return async () => {
      await this.#history.plumbing.execute({ args: ['update-ref', '-d', ref, revision] });
    };
  }

  override recordLayout(): string {
    return CONE_TRIE_LAYOUT;
  }

  override async *walkFamily(root: ConeRoot, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    if (root.isEmpty()) { return 'complete'; }
    if (!charge()) { return 'exhausted'; }
    const directory = (await this.#familiesOf(root)).get(FAMILY_DIRECTORIES[family]);
    if (directory === undefined) { return 'complete'; }
    return yield* this.#walkDirectory(directory, family, charge);
  }

  async *#walkDirectory(directory: string, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    const routes = this.#trie.routes(directory, charge);
    try {
      let next = await routes.next();
      while (next.done !== true) {
        if (!charge()) { return 'exhausted'; }
        const record = this.#records.decode(await this.#history.readBlob(next.value.oid));
        const key = record.key();
        if (key.family !== family || key.route !== next.value.route) {
          throw new ConeRecordError('Witness record does not match its cone trie address', { code: 'E_CONE_RECORD_CORRUPT' });
        }
        yield record;
        next = await routes.next();
      }
      return next.value;
    } finally {
      await routes.return('complete');
    }
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const families = await this.#familiesOf(root);
    const records: ConeRecord[] = [];
    for (const key of uniqueKeys(keys)) {
      const family = families.get(FAMILY_DIRECTORIES[key.family]);
      const blob = family === undefined ? null : await this.#trie.locate(family, key.route);
      if (blob !== null) {
        records.push(this.#decodeRecord(await this.#history.readBlob(blob), key));
      }
    }
    return new ConeRecordSnapshot(records);
  }

  override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
    return this.#records.overBound(record);
  }

  override async writeRecords(root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    if (records.length === 0) {
      return root;
    }
    const script = await this.#placementScript(await this.#familiesOf(root), records);
    return ConeRoot.at(await this.#writer.write(script));
  }

  override async readBasis(head: ConeBasisHead): Promise<StoredConeBasis | null> {
    const revision = await this.#history.readRef(head.ref());
    return revision === null ? null : await this.readBasisAt(head, revision);
  }

  override async readBasisAt(head: ConeBasisHead, revision: string): Promise<StoredConeBasis> {
    return await this.#readBasisTree(revision, head.ref(), head.lane);
  }

  override async storeBasis(basis: ConeBasis): Promise<StoredConeBasis> {
    return new StoredConeBasis(basis, await this.#writeBasisTree(basis));
  }

  override async publishBasis(
    head: ConeBasisHead,
    basis: ConeBasis,
    expected: StoredConeBasis | null,
  ): Promise<StoredConeBasis | null> {
    const stored = await this.storeBasis(basis);
    const { revision } = stored;
    const expectedRevision = expected === null ? null : expected.revision;
    if (revision === expectedRevision) {
      return stored;
    }
    return await this.#swapRef(head.ref(), revision, expectedRevision) ? stored : null;
  }

  override async retainBasis(lane: string, stored: StoredConeBasis): Promise<void> {
    const ref = buildConeRetainedRef(lane);
    for (let attempt = 0; attempt < RETAIN_ATTEMPTS; attempt += 1) {
      if (await this.#retainOnce(ref, stored.revision)) {
        return;
      }
    }
    throw new ConeRecordError('Retaining a captured cone basis kept losing to concurrent captures', {
      code: 'E_CONE_RETAIN_CONTENDED', context: { lane, attempts: RETAIN_ATTEMPTS },
    });
  }

  override async readRetainedBases(lane: string): Promise<readonly StoredConeBasis[]> {
    const ref = buildConeRetainedRef(lane);
    const current = await this.#history.readRef(ref);
    const entries = current === null ? [] : await this.#retainedEntries(current);
    const bases: StoredConeBasis[] = [];
    for (const entry of entries) {
      bases.push(await this.#readBasisTree(entry.revision, ref, lane));
    }
    return bases;
  }

  override async dropBasis(head: ConeBasisHead): Promise<void> {
    if (await this.#history.readRef(head.ref()) !== null) {
      await this.#history.deleteRef(head.ref());
    }
  }

  /** Adds `revision` to the retained bases unless it is there; false when another capture moved the ref first. */
  async #retainOnce(ref: string, revision: string): Promise<boolean> {
    const current = await this.#history.readRef(ref);
    const entries = current === null ? [] : await this.#retainedEntries(current);
    if (entries.some((entry) => entry.revision === revision)) {
      return true;
    }
    const sequence = (entries[entries.length - 1]?.sequence ?? 0) + 1;
    const next = [...entries, { sequence, revision }].slice(-CONE_RETAINED_BASES);
    return await this.#swapRef(ref, await this.#writeRetainedTree(next), current);
  }

  /** The retained bases under a retained-ref tree, oldest first. */
  async #retainedEntries(treeOid: string): Promise<RetainedEntry[]> {
    const top = await this.#history.readTreeObjectEntries(treeOid);
    const directory = top.length === 1 ? top[0] : undefined;
    if (directory?.name !== RETAINED_DIRECTORY || directory.type !== 'tree') {
      throw new ConeRecordError('Retained cone bases tree must hold exactly the r directory', {
        code: 'E_CONE_RECORD_CORRUPT', context: { tree: treeOid },
      });
    }
    return (await this.#history.readTreeObjectEntries(directory.oid))
      .map(retainedEntry)
      .sort((left, right) => left.sequence - right.sequence);
  }

  /** One fast-import that names every retained basis tree under `r/`. */
  async #writeRetainedTree(entries: readonly RetainedEntry[]): Promise<string> {
    const script = new GitFastImportTreeScript();
    for (const entry of entries) {
      script.graft(`${RETAINED_DIRECTORY}/${retainedName(entry.sequence, entry.revision)}`, entry.revision);
    }
    return await this.#writer.write(script);
  }

  /**
   * Compare-and-swaps `ref`; false when another writer moved it first. When the
   * ref did not move and the tree is gone, a GC removed the tree before the ref
   * named it (#1127): the store is unavailable, and a retry writes the tree again.
   */
  async #swapRef(ref: string, newOid: string, expectedOid: string | null): Promise<boolean> {
    try {
      await this.#history.compareAndSwapRef(ref, newOid, expectedOid);
      return true;
    } catch (error) {
      if (await this.#history.readRef(ref) !== expectedOid) {
        return false;
      }
      if (await this.#absent(newOid)) {
        throw new ConeStoreUnavailableError(`update ${ref}`, new PersistenceError(
          `Missing Git object: ${newOid}; a concurrent git gc removed it before the ref named it`,
          PersistenceError.E_MISSING_OBJECT, { cause: toGitError(error), context: { ref, oid: newOid } },
        ));
      }
      throw error;
    }
  }

  /** True only when `git cat-file -e` proves `oid` absent; any other failure proves nothing. */
  async #absent(oid: string): Promise<boolean> {
    try {
      await this.#history.plumbing.execute({ args: ['cat-file', '-e', oid] });
      return false;
    } catch (raw) {
      const error = toGitError(raw);
      return getExitCode(error) === ABSENT_OBJECT_EXIT_CODE && gitDiagnosticText(error) === '';
    }
  }

  /** The family directories of a records root, by name; the empty root has none. */
  async #familiesOf(root: ConeRoot): Promise<Map<string, string>> {
    const families = new Map<string, string>();
    const entries = root.isEmpty() ? [] : await trieTreeEntries(this.#history, root.revision());
    for (const entry of entries) {
      if (!ROOT_DIRECTORIES.has(entry.name) || entry.type !== 'tree') {
        throw new ConeRecordError(`Cone records root holds an unknown entry ${entry.name}`, {
          code: 'E_CONE_RECORD_CORRUPT',
          context: { root: root.revision(), name: entry.name },
        });
      }
      families.set(entry.name, entry.oid);
    }
    return families;
  }

  /** A fast-import program that grafts the current families and places `records` into them. */
  async #placementScript(families: ReadonlyMap<string, string>, records: readonly ConeRecord[]): Promise<GitFastImportTreeScript> {
    const script = new GitFastImportTreeScript();
    for (const [name, treeOid] of families) {
      script.graft(name, treeOid);
    }
    for (const [name, placed] of byFamily(records, this.#records)) {
      await this.#trie.place(script, { path: name, treeOid: families.get(name) ?? null }, placed);
    }
    return script;
  }

  #decodeRecord(bytes: Uint8Array, key: ConeRecordKey): ConeRecord {
    const record = decodedRecord(this.#records, bytes, key);
    if (!record.key().equals(key)) {
      throw new ConeRecordError('Stored cone record does not match its trie path', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { key: key.toString() },
      });
    }
    return record;
  }

  /** The basis a basis tree names; `ref` and `lane` name where it was found, for refusals. */
  async #readBasisTree(revision: string, ref: string, lane: string): Promise<StoredConeBasis> {
    const entries = new Map((await this.#history.readTreeObjectEntries(revision)).map((entry) => [entry.name, entry]));
    await this.#requireLayout({ ref, lane }, entries.get(LAYOUT_ENTRY));
    const frontier = entries.get(FRONTIER_ENTRY);
    if (frontier === undefined) {
      throw new ConeRecordError('Cone basis head has no frontier', { code: 'E_CONE_RECORD_CORRUPT', context: { ref } });
    }
    const basis = new ConeBasis(
      recordsRoot(entries.get(RECORDS_ENTRY), { ref, lane }),
      this.#frontiers.decode(await this.#history.readBlob(frontier.oid)),
      ownedReferenceMark(entries.get(OWNED_REFERENCES_ENTRY), { ref, lane }),
    );
    return new StoredConeBasis(basis, revision);
  }

  async #requireLayout(head: BasisLocation, layout: GitTreeObjectEntry | undefined): Promise<void> {
    if (layout === undefined) {
      throw layoutUnsupported(head, null);
    }
    if (this.#knownLayouts.has(layout.oid)) {
      return;
    }
    const marker = textDecode(await this.#history.readBlob(layout.oid));
    if (marker !== CONE_TRIE_LAYOUT) {
      throw layoutUnsupported(head, marker);
    }
    this.#knownLayouts.add(layout.oid);
  }

  async #writeBasisTree(basis: ConeBasis): Promise<string> {
    const script = new GitFastImportTreeScript();
    script.write(FRONTIER_ENTRY, this.#frontiers.encode(basis.frontier));
    script.write(LAYOUT_ENTRY, textEncode(CONE_TRIE_LAYOUT));
    if (basis.ownedReferences.holdsOwnedFacts) {
      script.write(OWNED_REFERENCES_ENTRY, textEncode(OWNED_REFERENCES_MARK));
    }
    if (!basis.root.isEmpty()) {
      script.graft(RECORDS_ENTRY, basis.root.revision());
    }
    return await this.#writer.write(script);
  }
}

/** A stored record that fails to decode is corruption (#1079); a defect stays a defect. */
function decodedRecord(codec: ConeRecordCborCodec, bytes: Uint8Array, key: ConeRecordKey): ConeRecord {
  try {
    return codec.decode(bytes);
  } catch (error) {
    if (error instanceof WarpError && !(error instanceof ConeRecordError)) {
      throw new ConeRecordError(`Stored cone record does not decode: ${error.message}`, {
        code: 'E_CONE_RECORD_CORRUPT', context: { key: key.toString(), decodeCode: error.code },
      });
    }
    throw error;
  }
}

/** Encoded records grouped by family directory, by route; a later record of the same key wins. */
function byFamily(records: readonly ConeRecord[], codec: ConeRecordCborCodec): Map<string, Map<string, Uint8Array>> {
  const families = new Map<string, Map<string, Uint8Array>>();
  for (const record of records) {
    const key = record.key();
    const name = FAMILY_DIRECTORIES[key.family];
    const family = families.get(name) ?? new Map<string, Uint8Array>();
    family.set(key.route, codec.encode(record));
    families.set(name, family);
  }
  return families;
}

/** The records root a basis tree names, or the empty root before anything is folded; any other object kind is corruption. */
function recordsRoot(entry: GitTreeObjectEntry | undefined, at: BasisLocation): ConeRoot {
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
function ownedReferenceMark(entry: GitTreeObjectEntry | undefined, at: BasisLocation): ConeOwnedReferenceMark {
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
async function trieTreeEntries(history: ConeTrieHistory, treeOid: string): Promise<readonly GitTreeObjectEntry[]> {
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

function layoutUnsupported(head: BasisLocation, marker: string | null): ConeRecordError {
  return new ConeRecordError(
    `Cone basis head ${head.ref} uses a record trie layout this version does not read; `
    + 'delete it to rebuild it from the writer chains',
    { code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { lane: head.lane, ref: head.ref, layout: marker ?? '(unmarked)' } },
  );
}

function retainedName(sequence: number, revision: string): string {
  return `${String(sequence).padStart(RETAINED_SEQUENCE_DIGITS, '0')}-${revision}`;
}

/** A retained entry named `<sequence>-<tree id>` and naming that tree, or a corrupt-store failure. */
function retainedEntry(entry: GitTreeObjectEntry): RetainedEntry {
  const separator = entry.name.indexOf('-');
  const sequence = Number(entry.name.slice(0, separator));
  const wellFormed = separator === RETAINED_SEQUENCE_DIGITS && Number.isSafeInteger(sequence)
    && entry.name.slice(separator + 1) === entry.oid && entry.type === 'tree';
  if (!wellFormed) {
    throw new ConeRecordError('Retained cone basis entry is malformed', { code: 'E_CONE_RECORD_CORRUPT', context: { name: entry.name } });
  }
  return { sequence, revision: entry.oid };
}

function uniqueKeys(keys: readonly ConeRecordKey[]): ConeRecordKey[] {
  return [...new Map(keys.map((key) => [key.toString(), key])).values()];
}
