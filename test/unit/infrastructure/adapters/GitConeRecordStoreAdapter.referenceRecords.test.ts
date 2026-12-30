/**
 * #1324, F-41: the Git cone store writes graph-reference records into the
 * `g` family directory of the record trie and reads them back equal, for an
 * owned and for a live reference. A second adapter over the same repository
 * reads them from Git, so no record comes from the writer's memory. An
 * element with no record reads as the empty reference record.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import ConeNodeRecord from '../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordKey from '../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeReferenceRecord from '../../../../src/domain/services/cone/ConeReferenceRecord.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import GitConeRecordStoreAdapter from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';
import { apply, node, SLOT_NAME, writer, written } from '../../domain/graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');
const BOB = node('user:bob');
const CAROL = node('user:carol');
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

async function fixture(): Promise<{ plumbing: Plumbing; history: GitTimelineHistoryAdapter; store: GitConeRecordStoreAdapter }> {
  const directory = await mkdtemp(join(tmpdir(), 'cone-reference-records-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  histories.push(history);
  return { plumbing, history, store: new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() }) };
}

/** The reference records of ALICE, which holds an owned fact, and of BOB, which holds a live value. */
function referenceRecords(): { readonly ownedRecord: ConeReferenceRecord; readonly liveRecord: ConeReferenceRecord } {
  const base = apply(WarpState.empty(), written(writer('seed', WarpState.empty()).addNode('user:alice').addNode('user:bob')));
  const state = apply(
    base,
    written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child'))),
    written(writer('dave', base).attachReference(BOB, SLOT_NAME, live('team/live'))),
  );
  return { ownedRecord: ConeReferenceRecord.of(ALICE, state.references), liveRecord: ConeReferenceRecord.of(BOB, state.references) };
}

describe('GitConeRecordStoreAdapter reference records (#1324, F-41)', () => {
  it('round-trips an owned and a live reference record through the Git store', async () => {
    const { ownedRecord, liveRecord } = referenceRecords();
    expect(ownedRecord.owned).toHaveLength(1);
    expect(ownedRecord.live).toHaveLength(0);
    expect(liveRecord.owned).toHaveLength(0);
    expect(liveRecord.live).toHaveLength(1);
    const { history, plumbing, store } = await fixture();

    const root = await store.writeRecords(ConeRoot.empty(), [ownedRecord, liveRecord]);

    const families = (await plumbing.execute({ args: ['ls-tree', '--name-only', root.revision()] })).trim().split('\n');
    expect(families).toEqual(['g']);
    const reopened = new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() });
    const snapshot = await reopened.readRecords(root, [ownedRecord.key(), liveRecord.key(), ConeRecordKey.forNodeReferences('user:carol')]);
    const readOwned = snapshot.references(ALICE);
    const readLive = snapshot.references(BOB);
    expect(readOwned.equals(ownedRecord)).toBe(true);
    expect(readLive.equals(liveRecord)).toBe(true);
    expect(readOwned.owned).toEqual(ownedRecord.owned);
    expect(readLive.live).toEqual(liveRecord.live);
    expect(readOwned.equals(liveRecord)).toBe(false);
    expect(snapshot.references(CAROL).isEmpty()).toBe(true);
  });

  it('reads a record trie without a reference family directory as no reference', async () => {
    const { plumbing, store } = await fixture();
    const aliceNode = new ConeNodeRecord({ ...ConeNodeRecord.empty('user:alice').fields(), addDots: new Set(['seed:1']) });

    const root = await store.writeRecords(ConeRoot.empty(), [aliceNode]);

    expect((await plumbing.execute({ args: ['ls-tree', '--name-only', root.revision()] })).trim().split('\n')).toEqual(['n']);
    const snapshot = await store.readRecords(root, [aliceNode.key(), ConeReferenceRecord.keyOf(ALICE)]);
    expect(snapshot.node('user:alice').addDots).toEqual(new Set(['seed:1']));
    expect(snapshot.references(ALICE).isEmpty()).toBe(true);
  });
});
