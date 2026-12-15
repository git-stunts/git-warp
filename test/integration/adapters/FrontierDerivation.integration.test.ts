import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import GitStorage from '../../../src/application/GitStorage.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import VerifiedDerivationRecord from '../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { buildConeDerivationRef, buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

describe('Frontier-relative derivation and dominance CAS promotion on real Git (#1479)', () => {
  afterEach(fixture.disposeWarpFixtures);

  it('derives immutably during concurrent writer advancement, proves fold-order root confluence, and enforces strict dominance', async () => {
    const path = await fixture.repository();
    const warp = await fixture.open(path);
    fixture.retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'task:1' }),
      intent.property.set({ subject: 'task:1', key: 'title', value: 'v1' }),
    ]));
    await warp.close();
    await fixture.unseen(path, 'bob', (patch) => {
      patch.addNode('task:2').setProperty('task:1', 'owner', 'bob');
    });

    const alice1 = fixture.git(path, ['rev-parse', buildWriterRef(fixture.GRAPH, 'alice')]);
    const bob1 = fixture.git(path, ['rev-parse', buildWriterRef(fixture.GRAPH, 'bob')]);
    const h1 = new Map([['alice', alice1], ['bob', bob1]]);
    const coneHeadRef = buildConeHeadRef(fixture.GRAPH);
    const initialConeHead = fixture.git(path, ['rev-parse', coneHeadRef]);

    const storage = await GitStorage.open({ cwd: path });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const runtimeStorage = resolveWarpStorage(storage).runtimeStorage;
      if (!(runtimeStorage instanceof GitCasRepositoryAdapter)) {
        throw new Error('expected GitCasRepositoryAdapter');
      }
      const services = await runtimeStorage.createConeDerivationServices({
        timelineName: fixture.GRAPH,
        codec: ports.codec,
        crypto: ports.crypto,
        commitMessageCodec: ports.commitMessageCodec,
        random: ports.random,
      });

      // 1. Concurrent writer advance during verifyFrontier does not abort or contaminate H1.
      const derivedAB = await services.derivation.verifyFrontier({
        frontier: h1,
        derivationId: 'h1-ab',
        writerOrder: ['alice', 'bob'],
        onBeforeFinalize: async () => {
          await fixture.unseen(path, 'alice', (patch) => {
            patch.setProperty('task:1', 'title', 'v2-concurrent');
          });
        },
      });
      const derivedBA = await services.derivation.verifyFrontier({
        frontier: h1,
        derivationId: 'h1-ba',
        writerOrder: ['bob', 'alice'],
      });
      expect(derivedAB).toBeInstanceOf(VerifiedDerivationRecord);
      expect(derivedBA).toBeInstanceOf(VerifiedDerivationRecord);
      if (!(derivedAB instanceof VerifiedDerivationRecord) || !(derivedBA instanceof VerifiedDerivationRecord)) {
        throw new Error('expected VerifiedDerivationRecord');
      }
      expect(derivedAB.root.equals(derivedBA.root)).toBe(true);
      expect(derivedAB.revision).toBe(derivedBA.revision);
      expect(fixture.git(path, ['rev-parse', buildConeDerivationRef(fixture.GRAPH, 'h1-ab')])).toBe(derivedAB.revision);
      expect(fixture.git(path, ['rev-parse', coneHeadRef])).toBe(initialConeHead);

      // 2. Promote H1 (strictly dominates initial alice-only cone/head) -> archives initial head before CAS swap.
      const head = ConeBasisHead.forLane(fixture.GRAPH);
      const promoted1 = await services.promoter.promoteConeHead(head, derivedAB);
      expect(promoted1).toEqual({ status: 'promoted', revision: derivedAB.revision, archived: initialConeHead });
      expect(fixture.git(path, ['rev-parse', coneHeadRef])).toBe(derivedAB.revision);
      expect(fixture.git(path, ['rev-parse', `refs/warp-local/${fixture.GRAPH}/basis-archive/cone/head/${initialConeHead}`]))
        .toBe(initialConeHead);

      // 3. Re-promoting identical H1 is a zero-churn no-op.
      expect(await services.promoter.promoteConeHead(head, derivedBA)).toEqual({
        status: 'already-current', revision: derivedAB.revision,
      });

      // 4. Advance alice (already at alice2) and bob (bob2) to create H2 = (alice2, bob1) vs H_incomp = (alice1, bob2).
      const alice2 = fixture.git(path, ['rev-parse', buildWriterRef(fixture.GRAPH, 'alice')]);
      await fixture.unseen(path, 'bob', (patch) => {
        patch.setProperty('task:2', 'status', 'active');
      });
      const bob2 = fixture.git(path, ['rev-parse', buildWriterRef(fixture.GRAPH, 'bob')]);

      const derivedH2 = await services.derivation.verifyFrontier({
        frontier: new Map([['alice', alice2], ['bob', bob1]]),
        derivationId: 'h2',
      });
      const derivedIncomp = await services.derivation.verifyFrontier({
        frontier: new Map([['alice', alice1], ['bob', bob2]]),
        derivationId: 'h-incomp',
      });
      if (!(derivedH2 instanceof VerifiedDerivationRecord) || !(derivedIncomp instanceof VerifiedDerivationRecord)) {
        throw new Error('expected VerifiedDerivationRecord');
      }

      expect(await services.promoter.promoteConeHead(head, derivedH2)).toEqual({
        status: 'promoted', revision: derivedH2.revision, archived: derivedAB.revision,
      });
      // Dominated H1 and incomparable (alice1, bob2) are both refused without regressing cone/head.
      expect(await services.promoter.promoteConeHead(head, derivedAB)).toEqual({
        status: 'refused-dominated', currentRevision: derivedH2.revision, relation: 'strictly-dominated',
      });
      expect(await services.promoter.promoteConeHead(head, derivedIncomp)).toEqual({
        status: 'refused-incomparable', currentRevision: derivedH2.revision, relation: 'incomparable',
      });
      expect(fixture.git(path, ['rev-parse', coneHeadRef])).toBe(derivedH2.revision);
    } finally {
      await storage.close();
    }
  });
});
