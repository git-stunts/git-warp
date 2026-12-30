import type SelectionDirectoryLayout from '../../domain/retained/SelectionDirectoryLayout.ts';
import { retainedEntry, retainedName, type RetainedEntry } from './GitRetainedConeEntry.ts';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../domain/errors/ConeStoreUnavailableError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import ConeBasis from '../../domain/services/cone/ConeBasis.ts';
import type ConeBasisHead from '../../domain/services/cone/ConeBasisHead.ts';
import type { ConeRecord } from '../../domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../domain/services/cone/ConeRecordKey.ts';
import type ConeRecordOverBound from '../../domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordSnapshot from '../../domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../domain/services/cone/ConeRoot.ts';
import StoredConeBasis from '../../domain/services/cone/StoredConeBasis.ts';
import { drawEntropy } from '../../domain/utils/EntropyDraw.ts';
import { hexEncode, textDecode } from '../../domain/utils/bytes.ts';
import { buildConeDerivationRef, buildConeRetainedRef } from '../../domain/utils/ConeRefLayout.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import ConeRecordStorePort, { type ConeRecordWalk, type ConeWitnessFamily } from '../../ports/ConeRecordStorePort.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import ConeFrontierCborCodec from './ConeFrontierCborCodec.ts';
import ConeRecordCborCodec from './ConeRecordCborCodec.ts';
import ConeWitnessCborCodec from './ConeWitnessCborCodec.ts';
import {
  buildBasisTreeScript,
  checkBasisLayoutMarker,
  CONE_TRIE_LAYOUT,
  FRONTIER_ENTRY,
  frontierBlobOid,
  LAYOUT_ENTRY,
  layoutUnsupported,
  OWNED_REFERENCES_ENTRY,
  ownedReferenceMark,
  RECORDS_ENTRY,
  recordsRoot,
  resolveBasisLayouts,
  WITNESS_ENTRY,
  witnessBlobOid,
  type BasisLayoutMarkers,
  type BasisLocation,
} from './GitConeBasisTreeEntries.ts';
export { CONE_TRIE_LAYOUT };
import GitConeRecordTrie from './GitConeRecordTrie.ts';
import { readGitCasErrorCode } from './GitCasErrorCode.ts';
import GitConeStoreHost from './GitConeStoreHost.ts';
import GitFastImportTreeScript from './GitFastImportTreeScript.ts';
import GitFastImportTreeWriter from './GitFastImportTreeWriter.ts';
import { isObjectFault } from './ObservationObjectFault.ts';
import { getExitCode, gitDiagnosticText, type GitPlumbing, toGitError } from './gitErrorClassification.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';
import StoredConePart from './StoredConePart.ts';

/** The history surface the trie needs: session-backed object reads, fast-import and ref compare-and-swap. */
export type ConeTrieHistory = {
  readonly plumbing: Pick<GitPlumbing, 'execute'>;
  readBlob(oid: string): Promise<Uint8Array>;
  readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]>;
  readRef(ref: string): Promise<string | null>;
  compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void>;
  deleteRef(ref: string): Promise<void>;
};

const FAMILY_DIRECTORIES = Object.freeze({ node: 'n', edge: 'e', dot: 'd', admission: 'i', selection: 's', reference: 'g', posting: 'p' });
const ROOT_DIRECTORIES: ReadonlySet<string> = new Set(Object.values(FAMILY_DIRECTORIES));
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
 * Layout 8 bases have no edge posting lists (`p`, #1437), so a read of a
 * posting list over them would find no edge.
 * Layout 9 bases have no presence blocks (#1293), so a selection by property
 * key or byte content over them would find no element.
 * Layout 10 bases can lack the overruled clears of a register (#1669), and
 * their records do not say so, so a write over them could omit a clear from
 * its link (#1678).
 */
/** Captured bases a clone keeps reachable under its retained ref, most recent first to survive. */
export const CONE_RETAINED_BASES = 64;
const RETAINED_DIRECTORY = 'r';
/** The stored trees a refusal can name. */
const RECORDS_TRIE_TREE = 'Cone records trie tree';
const BASIS_TREE = 'Cone basis tree';
const RETAINED_TREE = 'Retained cone bases tree';
const RETAIN_ATTEMPTS = 4;
/** `git cat-file -e` exits 1, and prints nothing, only for an object that is not there. */
const ABSENT_OBJECT_EXIT_CODE = 1;

/**
 * Stores cone records as a Git tree trie (layout 11). The records root holds
 * one directory per family (`n`, `e`, `d`, `i`, `s`, `g`, `p`); each is an adaptive 16-way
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
 * the `frontier` blob, the `layout` marker blob, the canonical CBOR `witness`
 * blob (#1501), the `owned-references` mark blob when the records hold an
 * owned graph reference fact (#1310) and, once anything is folded, the
 * `records` trie. A head with another layout or none is refused; a layout-11
 * head without `witness` triggers `DerivedBasisRebuildRequiredError`.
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
  readonly #witnesses: ConeWitnessCborCodec;
  readonly #trie: GitConeRecordTrie;
  readonly #writer: GitFastImportTreeWriter;
  readonly #layouts: BasisLayoutMarkers;
  readonly #random: RandomPort;
  /** Layout blobs already read and found to be this adapter's layout. */
  readonly #knownLayouts = new Set<string>();

  constructor(options: { readonly history: ConeTrieHistory; readonly codec: CodecPort; readonly random: RandomPort; readonly directory?: SelectionDirectoryLayout }) {
    super();
    this.#layouts = resolveBasisLayouts(options.directory);
    this.#random = options.random;
    this.#history = new GitConeStoreHost(options.history);
    this.#records = new ConeRecordCborCodec(options.codec);
    this.#frontiers = new ConeFrontierCborCodec(options.codec);
    this.#witnesses = new ConeWitnessCborCodec(options.codec);
    this.#trie = new GitConeRecordTrie(async (treeOid) => await namedTreeEntries(this.#history, treeOid, RECORDS_TRIE_TREE));
    this.#writer = new GitFastImportTreeWriter({ plumbing: this.#history.plumbing, random: options.random });
  }

  override async pinReadRoot(root: ConeRoot): Promise<() => Promise<void>> {
    const revision = root.revision();
    const ref = `refs/warp-local/read-sessions/${hexEncode(drawEntropy(this.#random, 16))}`;
    try {
      await this.#history.compareAndSwapRef(ref, revision, null);
    } catch (error) {
      if (isObjectFault(error)) {
        throw new ConeRecordError(`Cone records root ${revision} is a damaged Git object`, { code: 'E_CONE_RECORD_CORRUPT', context: { root: revision } });
      }
      return await this.#refFailure(ref, revision, error);
    }
    return async () => await this.#releaseReadPin(ref, revision);
  }

  async #releaseReadPin(ref: string, revision: string): Promise<void> {
    try {
      await this.#history.plumbing.execute({ args: ['update-ref', '-d', ref, revision] });
    } catch (error) {
      // An acknowledgement can be lost after Git has already removed this pin.
      const absent = await this.#history.readRef(ref).then(current => current === null, () => false);
      if (!absent) { throw error; }
    }
  }

  override recordLayout(): string {
    return this.#layouts.layout;
  }

  override async *walkFamily(root: ConeRoot, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    if (root.isEmpty()) { return 'complete'; }
    if (!charge()) { return 'exhausted'; }
    const directory = (await this.#familiesOf(root)).get(FAMILY_DIRECTORIES[family]);
    if (directory === undefined) { return 'complete'; }
    return yield* this.#trie.walkRecords(directory, family, {
      charge, readRecord: async oid => decodedRecord(this.#records, await this.#history.readBlob(oid), { oid }),
    });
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

  /** True iff `revision` is listed in `refs/warp/<lane>/cone/retained` without decoding basis trees (#1484). */
  async hasRetainedRevision(lane: string, revision: string): Promise<boolean> {
    const current = await this.#history.readRef(buildConeRetainedRef(lane));
    return current !== null && (await this.#retainedEntries(current)).some((entry) => entry.revision === revision);
  }

  override async dropBasis(head: ConeBasisHead): Promise<void> {
    if (await this.#history.readRef(head.ref()) !== null) {
      await this.#history.deleteRef(head.ref());
    }
  }

  /** Anchors a stored basis under an isolated immutable derivation ref without moving `cone/head` (#1479). */
  async anchorDerivation(lane: string, derivationId: string, stored: StoredConeBasis): Promise<string> {
    const ref = buildConeDerivationRef(lane, derivationId);
    const existing = await this.#history.readRef(ref);
    if (existing === stored.revision) {
      return ref;
    }
    if (existing !== null) {
      throw new ConeRecordError(`Derivation ref ${ref} already anchors another revision`, {
        code: 'E_DERIVATION_REF_EXISTS',
        context: { lane, ref, existing, revision: stored.revision },
      });
    }
    const created = await this.#swapRef(ref, stored.revision, null);
    if (!created && await this.#history.readRef(ref) !== stored.revision) {
      throw new ConeRecordError(`Derivation ref ${ref} already anchors another revision`, {
        code: 'E_DERIVATION_REF_EXISTS',
        context: { lane, ref, revision: stored.revision },
      });
    }
    return ref;
  }

  /** Reads an immutable frontier-relative derivation anchored under `refs/warp/<lane>/cone/derivations/<id>` (#1479). */
  async readDerivation(lane: string, derivationId: string): Promise<StoredConeBasis | null> {
    const ref = buildConeDerivationRef(lane, derivationId);
    const revision = await this.#history.readRef(ref);
    return revision === null ? null : await this.#readBasisTree(revision, ref, lane);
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
    const top = await namedTreeEntries(this.#history, treeOid, RETAINED_TREE);
    const directory = top.length === 1 ? top[0] : undefined;
    if (directory?.name !== RETAINED_DIRECTORY || directory.type !== 'tree') {
      throw new ConeRecordError('Retained cone bases tree must hold exactly the r directory', {
        code: 'E_CONE_RECORD_CORRUPT', context: { tree: treeOid },
      });
    }
    return (await namedTreeEntries(this.#history, directory.oid, RETAINED_TREE))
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
      return await this.#refFailure(ref, newOid, error);
    }
  }

  /** A ref update can lose its object to concurrent pruning before Git publishes it. */
  async #refFailure(ref: string, oid: string, error: unknown): Promise<never> {
    if (await this.#absent(oid)) {
      throw new ConeStoreUnavailableError(`update ${ref}`, new PersistenceError(
        `Missing Git object: ${oid}; a concurrent git gc removed it before the ref named it`,
        PersistenceError.E_MISSING_OBJECT, { cause: toGitError(error), context: { ref, oid } },
      ));
    }
    throw error;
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
    const entries = root.isEmpty() ? [] : await namedTreeEntries(this.#history, root.revision(), RECORDS_TRIE_TREE);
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
    const record = decodedRecord(this.#records, bytes, { key: key.toString() });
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
    const at: BasisLocation = { ref, lane };
    const entries = new Map((await namedTreeEntries(this.#history, revision, BASIS_TREE)).map((entry) => [entry.name, entry]));
    await this.#requireLayout(at, entries.get(LAYOUT_ENTRY));
    const frontierOid = frontierBlobOid(entries.get(FRONTIER_ENTRY), at);
    const root = recordsRoot(entries.get(RECORDS_ENTRY), at);
    const mark = ownedReferenceMark(entries.get(OWNED_REFERENCES_ENTRY), at);
    const witnessOid = witnessBlobOid(entries.get(WITNESS_ENTRY), at);
    const frontier = this.#frontiers.decode(await this.#history.readBlob(frontierOid));
    const witness = this.#witnesses.decode(await this.#history.readBlob(witnessOid));
    return new StoredConeBasis(new ConeBasis({ root, frontier, ownedReferences: mark, witness }), revision);
  }

  async #requireLayout(head: BasisLocation, layout: GitTreeObjectEntry | undefined): Promise<void> {
    if (layout === undefined) {
      throw layoutUnsupported(head, null);
    }
    if (this.#knownLayouts.has(layout.oid)) {
      return;
    }
    const marker = textDecode(await this.#history.readBlob(layout.oid));
    checkBasisLayoutMarker(head, marker, this.#layouts);
    this.#knownLayouts.add(layout.oid);
  }

  async #writeBasisTree(basis: ConeBasis): Promise<string> {
    const script = buildBasisTreeScript(basis, {
      layout: this.#layouts.layout, frontiers: this.#frontiers, witnesses: this.#witnesses,
    });
    return await this.#writer.write(script);
  }
}

/** A stored record that does not decode, or that its own class refuses, is corruption (#1079, #1111); a defect stays a defect. */
function decodedRecord(codec: ConeRecordCborCodec, bytes: Uint8Array, at: Readonly<Record<string, string>>): ConeRecord {
  return new StoredConePart('Stored cone record does not decode', at).built(() => codec.decode(bytes));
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

/**
 * The entries of one stored tree; `name` says which kind of tree a refusal is about.
 * git-cas reports an object that is not a tree as `TREE_PARSE_ERROR`, which is corruption.
 */
async function namedTreeEntries(
  history: ConeTrieHistory,
  treeOid: string,
  name: string,
): Promise<readonly GitTreeObjectEntry[]> {
  try {
    return await history.readTreeObjectEntries(treeOid);
  } catch (error) {
    if (readGitCasErrorCode(error) === GIT_CAS_TREE_PARSE_ERROR) {
      throw new ConeRecordError(`${name} ${treeOid} is not a tree`, {
        code: 'E_CONE_RECORD_CORRUPT', context: { tree: treeOid },
      });
    }
    throw error;
  }
}

function uniqueKeys(keys: readonly ConeRecordKey[]): ConeRecordKey[] {
  return [...new Map(keys.map((key) => [key.toString(), key])).values()];
}
