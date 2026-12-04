/**
 * #819, Baker Street F-25: the entity admission inventory reads retained
 * patches, so each patch passes owned-reference admission as a whole before
 * its entity admissions are read. A patch that admits an entity and attaches
 * an owned graph reference is refused while the gate is closed, with the
 * error canonical materialization throws; an open policy lists the entity,
 * and a live attach keeps the entity listed with the gate closed.
 */

import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import EntityAdmissionInventoryBasis from '../../../../src/domain/entity/EntityAdmissionInventoryBasis.ts';
import PatchJournalEntityAdmissionInventory from '../../../../src/domain/entity/PatchJournalEntityAdmissionInventory.ts';
import type RetainedEntityAdmission from '../../../../src/domain/entity/RetainedEntityAdmission.ts';
import type ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import EntityAdmissionBoundary from '../../../../src/domain/types/EntityAdmissionBoundary.ts';
import EntityAdmissionOrigin from '../../../../src/domain/types/EntityAdmissionOrigin.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import type { PatchCommitMessage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import PatchJournalPort, { type AppendPatchRequest, type PublishedPatch } from '../../../../src/ports/PatchJournalPort.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { node, OPEN_ADMISSION, seeded, SLOT_NAME, writer } from '../graph/reference/referenceAttachHarness.ts';

const WRITER = 'mallory';
const SHA = 'a'.repeat(40);
const SUBJECT = 'capture:one';
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

/** One writer history served from memory. */
class OneWriterJournal extends PatchJournalPort {
  readonly #history: readonly PatchEntry[];

  constructor(history: readonly PatchEntry[]) {
    super();
    this.#history = history;
  }

  override appendPatch(_request: AppendPatchRequest): Promise<PublishedPatch> {
    throw new Error('OneWriterJournal does not publish patches');
  }

  override readPatch(_message: PatchCommitMessage): Promise<Patch> {
    throw new Error('OneWriterJournal reads through scanPatchHistory');
  }

  override scanPatchRange(): WarpStream<PatchEntry> {
    throw new Error('OneWriterJournal scans retained history only');
  }

  override scanPatchHistory(): WarpStream<PatchEntry> {
    return WarpStream.from(this.#history);
  }
}

/** A patch that admits SUBJECT (a node add and its payload) and then attaches `reference` on `user:alice`. */
function entityPatchWithAttach(reference: ReturnType<typeof owned> | ReturnType<typeof live>): PatchEntry {
  const [attach] = writer(WRITER, seeded(['user:alice'])).attachReference(node('user:alice'), SLOT_NAME, reference).build().ops;
  if (attach === undefined) {
    throw new Error('the builder made no attach op');
  }
  return new PatchEntry({
    sha: SHA,
    patch: new Patch({
      writer: WRITER, lamport: 1, context: {},
      ops: [new NodeAdd(SUBJECT, Dot.create(WRITER, 1)), new NodePropSet(SUBJECT, 'body', 'one'), attach],
      entityAdmissions: [new EntityAdmissionBoundary({ operationIndex: 0, operationCount: 2, origin: EntityAdmissionOrigin.suppliedSubject() })],
    }),
  });
}

async function subjects(entry: PatchEntry, admission?: ReferenceAdmissionPolicy): Promise<string[]> {
  const inventory = new PatchJournalEntityAdmissionInventory({
    journal: new OneWriterJournal([entry]), ...(admission === undefined ? {} : { admission }),
  });
  const listed: RetainedEntityAdmission[] = [];
  for await (const admitted of inventory.scan(new EntityAdmissionInventoryBasis({ frontier: new Map([[WRITER, SHA]]), worldlineName: 'captures' }))) {
    listed.push(admitted);
  }
  return listed.map((admitted) => admitted.subject);
}

describe('PatchJournalEntityAdmissionInventory owned-reference admission', () => {
  it('refuses a patch with an owned attach while the gate is closed, and lists none of its entities', async () => {
    await expect(subjects(entityPatchWithAttach(owned('team/child')))).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('lists the entity of the same patch under an open policy', async () => {
    await expect(subjects(entityPatchWithAttach(owned('team/child')), OPEN_ADMISSION)).resolves.toEqual([SUBJECT]);
  });

  it('lists the entity of a patch with a live attach while the gate is closed', async () => {
    await expect(subjects(entityPatchWithAttach(live('team/live')))).resolves.toEqual([SUBJECT]);
  });

  it('refuses a policy that is not a ReferenceAdmissionPolicy', () => {
    expect(() => new PatchJournalEntityAdmissionInventory({
      journal: new OneWriterJournal([]),
      // @ts-expect-error a look-alike object is not a ReferenceAdmissionPolicy
      admission: { requirePatch: () => undefined },
    })).toThrow(expect.objectContaining({ code: 'E_ENTITY_ADMISSION_INVENTORY_ADMISSION' }));
  });
});
