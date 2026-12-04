import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import type { ReferenceOwner } from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReferenceRecord from '../../../../../src/domain/services/cone/ConeReferenceRecord.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeWriteBasis from '../../../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../../../src/domain/services/cone/ConeWriteTargets.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import defaultCborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const LANE = 'events';
const ALICE = node('user:alice');
const BOB = node('user:bob');
const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });
const EDGE_SLOT = new AttachmentKey(SLOT_NAME);
const EDGE_KEY = encodeEdgeKey('user:alice', 'user:bob', 'follows');

/** A lane whose feed holds a seed patch and three attaches: owned on ALICE, live on EDGE and owned on EDGE. */
async function folded(): Promise<{ readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly full: WarpState }> {
  const feed = new MemoryConeFeed(LANE);
  const seed = writer('seed', WarpState.empty()).addNode('user:alice').addNode('user:bob').addEdge('user:alice', 'user:bob', 'follows');
  const entries: PatchEntry[] = [feed.append('seed', [...seed.build().ops])];
  const base = apply(WarpState.empty(), written(seed));
  entries.push(feed.append('carol', [...writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')).build().ops]));
  entries.push(feed.append('dave', [...writer('dave', base).attachReference(EDGE, SLOT_NAME, live('team/live')).build().ops]));
  entries.push(feed.append('erin', [...writer('erin', base).attachReference(EDGE, 'mirror', owned('team/other')).build().ops]));
  const cone = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: LANE, admission: OPEN_ADMISSION });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new Error('expected a cone basis');
  }
  return { cone, basis, full: reducePatches(entries.map((entry) => ({ patch: entry.patch, sha: entry.sha })), WarpState.empty(), { admission: OPEN_ADMISSION }) };
}

function factIds(owners: readonly ReferenceOwner[], state: WarpState): string[] {
  return state.references.facts().facts().filter((fact) => owners.some((owner) => fact.isOwnedBy(owner))).map((fact) => fact.attachment.toString());
}

describe('cone reference records (#819)', () => {
  it('folds owned and live attaches into reference records that read as a full reduction does', async () => {
    const { cone, basis, full } = await folded();
    const references = await cone.reader.references(basis.root, [ALICE, EDGE]);
    expect(references.ownedEntries()).toEqual(full.references.ownedEntries());
    expect(references.liveRegisters()).toEqual(full.references.liveRegisters());
    expect(references.slot(EDGE, EDGE_SLOT)).toEqual(full.references.slot(EDGE, EDGE_SLOT));
    expect((await cone.reader.node(basis.root, 'user:alice')).addDots).toEqual(new Set(full.nodeAlive.getDots('user:alice')));
  });

  it('indexes an edge-owned fact under the edge and under both endpoint nodes', async () => {
    const { cone, basis, full } = await folded();
    const atBob = await cone.reader.references(basis.root, [BOB]);
    expect(atBob.facts().facts().map((fact) => fact.attachment.toString())).toEqual(factIds([EDGE], full));
    expect(atBob.liveRegisters()).toEqual([]);
    const atAlice = await cone.reader.references(basis.root, [ALICE]);
    expect(atAlice.facts().size).toBe(2);
  });

  it('loads the facts of removal targets and of their incident edges into the write basis', async () => {
    const { cone, basis, full } = await folded();
    const bob = await ConeWriteBasis.capture({ reader: cone.reader, basis, targets: new ConeWriteTargets({ nodes: ['user:bob'], edges: [] }), policy: 'warn' });
    expect(bob.ownershipFacts().facts().map((fact) => fact.attachment.toString())).toEqual(factIds([EDGE], full));
    const alice = await ConeWriteBasis.capture({ reader: cone.reader, basis, targets: new ConeWriteTargets({ nodes: ['user:alice'], edges: [] }), policy: 'reject' });
    expect(alice.ownershipFacts().size).toBe(2);
    const edge = await ConeWriteBasis.capture({ reader: cone.reader, basis, targets: new ConeWriteTargets({ nodes: [], edges: [{ from: 'user:alice', to: 'user:bob', label: 'follows' }] }), policy: 'reject' });
    expect(edge.ownershipFacts().facts().map((fact) => fact.attachment.toString())).toEqual(factIds([EDGE], full));
    expect(edge.nodeDots('user:alice')).toEqual([]);
    expect(alice.nodeDots('user:alice')).toEqual([...full.nodeAlive.getDots('user:alice')].sort());
  });

  it('keeps a reference record equal through the cone record codec, with canonical reference bytes', async () => {
    const { cone, basis } = await folded();
    const records = await cone.reader.records(basis.root, [ConeRecordKey.forNodeReferences('user:alice'), ConeRecordKey.forEdgeReferences(EDGE_KEY)]);
    const codec = new ConeRecordCborCodec(defaultCborCodec);
    const stored = records.records();
    expect(stored).toHaveLength(2);
    for (const record of stored) {
      expect(record).toBeInstanceOf(ConeReferenceRecord);
      const decoded = codec.decode(codec.encode(record));
      expect(decoded).toBeInstanceOf(ConeReferenceRecord);
      expect(record instanceof ConeReferenceRecord && decoded instanceof ConeReferenceRecord && decoded.equals(record)).toBe(true);
      expect(codec.encode(decoded)).toEqual(codec.encode(record));
    }
  });

  it('refuses stored reference records that are malformed, with an invalid element or with invalid reference bytes', () => {
    const codec = new ConeRecordCborCodec(defaultCborCodec);
    const decode = (value: object) => () => codec.decode(defaultCborCodec.encode(value));
    const corrupt = expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' });
    expect(decode({ kind: 'reference', element: ['a'] })).toThrow(corrupt);
    expect(decode({ kind: 'reference', element: ['a', 'b'], owned: [], live: [] })).toThrow(corrupt);
    const eventId = { lamport: 1, writerId: 'w', patchSha: 'a'.repeat(40), opIndex: 0 };
    const live = [{ owner: ['a'], slot: SLOT_NAME, reference: new Uint8Array([1]), eventId }];
    expect(decode({ kind: 'reference', element: ['a'], owned: [], live })).toThrow(corrupt);
  });

  it('refuses a reference record that holds a fact or a live value of another element', async () => {
    const { cone, basis } = await folded();
    const atAlice = await cone.reader.references(basis.root, [ALICE]);
    const carol = node('user:carol');
    expect(() => new ConeReferenceRecord({ element: carol, owned: atAlice.ownedEntries(), live: [] })).toThrow(ConeRecordError);
    const atEdge = await cone.reader.references(basis.root, [EDGE]);
    expect(() => new ConeReferenceRecord({ element: ALICE, owned: [], live: atEdge.liveRegisters() })).toThrow(ConeRecordError);
    expect(() => new ConeReferenceRecord({ element: Object({}), owned: [], live: [] })).toThrow(ConeRecordError);
  });

  it('reads an owner with no record as an empty reference record', async () => {
    const { cone, basis } = await folded();
    expect((await cone.reader.references(basis.root, [node('user:nobody')])).isEmpty).toBe(true);
    expect(ConeReferenceRecord.empty(ALICE).isEmpty()).toBe(true);
  });
});

