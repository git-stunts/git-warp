/**
 * #1310: the Git cone store keeps the owned-reference mark of a basis in the
 * basis tree, beside the frontier and the layout marker. A basis without
 * owned facts has no mark entry, so its tree is unchanged. Reading the mark
 * reads no blob and no record.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../src/domain/services/cone/ConeWriterPosition.ts';
import GitConeRecordStoreAdapter from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';

const LANE = 'events';
const HEAD_OF_LANE = ConeBasisHead.forLane(LANE);
const HEAD = `refs/warp/${LANE}/cone/head`;
const FRONTIER = ConeFrontier.empty().advanced('w1', new ConeWriterPosition('a'.repeat(40), 1));
const directories: string[] = [];
const histories: GitTimelineHistoryAdapter[] = [];

afterEach(async () => {
  for (const history of histories.splice(0)) {
    await history.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture(directoryLayout = SelectionDirectoryLayout.CURRENT) {
  const directory = await mkdtemp(join(tmpdir(), 'cone-store-owned-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  histories.push(history);
  const store = new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort(), directory: directoryLayout });
  return { plumbing, history, store };
}

async function entryNames(plumbing: Plumbing, revision: string): Promise<string[]> {
  return (await plumbing.execute({ args: ['ls-tree', '--name-only', revision] })).trim().split('\n');
}

describe('GitConeRecordStoreAdapter owned-reference mark (#1310)', () => {
  it.each([SelectionDirectoryLayout.CURRENT.bucketCapacity, 2])('recovers the mark without a blob read at directory capacity %i', async (capacity) => {
    const directory = new SelectionDirectoryLayout(capacity);
    const { history, plumbing, store } = await fixture(directory);
    const heldBasis = new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.HELD, witness: ConeBasisWitness.empty() });
    const published = await store.publishBasis(HEAD_OF_LANE, heldBasis, null);
    expect(await entryNames(plumbing, published?.revision ?? '')).toContain('owned-references');

    const reopened = new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort(), directory });
    await reopened.readBasis(HEAD_OF_LANE);
    const blobs = vi.spyOn(history, 'readBlob');
    const stored = await reopened.readBasis(HEAD_OF_LANE);

    expect(stored?.basis.ownedReferences).toBe(ConeOwnedReferenceMark.HELD);
    expect(stored?.basis.equals(heldBasis)).toBe(true);
    // Frontier and witness are the only blobs read once layout is known; owned-references costs 0 blob reads.
    expect(blobs).toHaveBeenCalledTimes(2);
  });

  it('writes no mark entry for a basis without owned facts and reads it as unmarked', async () => {
    const { plumbing, store } = await fixture();
    const unmarked = new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() });
    const published = await store.publishBasis(HEAD_OF_LANE, unmarked, null);

    expect(await entryNames(plumbing, published?.revision ?? '')).toEqual(['frontier', 'layout', 'witness']);
    expect((await store.readBasis(HEAD_OF_LANE))?.basis.ownedReferences).toBe(ConeOwnedReferenceMark.NONE);
  });

  it('refuses a mark entry that is not a blob as corruption', async () => {
    const { history, plumbing, store } = await fixture();
    const published = await store.publishBasis(
      HEAD_OF_LANE, new ConeBasis({ root: ConeRoot.empty(), frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, witness: ConeBasisWitness.empty() }), null,
    );
    const revision = published?.revision ?? '';
    const frontier = (await plumbing.execute({ args: ['rev-parse', `${revision}:frontier`] })).trim();
    const layout = (await plumbing.execute({ args: ['rev-parse', `${revision}:layout`] })).trim();
    const witness = (await plumbing.execute({ args: ['rev-parse', `${revision}:witness`] })).trim();
    const tree = await history.writeTree([]);
    await history.updateRef(HEAD, await history.writeTree([
      `100644 blob ${frontier}\tfrontier`,
      `100644 blob ${layout}\tlayout`,
      `040000 tree ${tree}\towned-references`,
      `100644 blob ${witness}\twitness`,
    ]));

    await expect(store.readBasis(HEAD_OF_LANE)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });
});
