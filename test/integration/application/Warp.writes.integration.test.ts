import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  Coordinate,
  GitStorage,
  UnretainedWriteReceipt,
  Warp,
  WarpAccessDenied,
  WarpAccessPort,
  WarpAddress,
  WarpWriteGrant,
} from '../../../index.ts';
import type { WarpCompositionOverrideOptions } from '../../../testing.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import type ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import WritePublicationProbe from '../../../src/domain/services/write/WritePublicationProbe.ts';
import { textEncode } from '../../../src/domain/utils/bytes.ts';
import { canonicalStringify } from '../../../src/domain/utils/canonicalStringify.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { buildWriteAttemptsPrefix } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitWriteAttemptJournalAdapter from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import { openRuntimeHostProduct } from '../../../src/domain/warp/RuntimeHostProduct.ts';
import {
  GRAPH,
  TestAccess,
  attemptRefs,
  composed,
  crashingAt,
  disposeWarpFixtures,
  git,
  indeterminate,
  materialized,
  nodeProperties,
  open,
  openSwept,
  overrideWithFixedClock,
  repository,
  retained,
  tip,
  unpublished,
} from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

describe('Warp.open and as(writer).execute', () => {
  it('publishes through custody on a fresh repository and returns a parsable Coordinate', async () => {
    const path = await repository();
    const warp = await open(path);

    const receipt = retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo:one' })));

    expect(receipt.outcome.kind).toBe('derived');
    expect(receipt.writer).toBe('alice');
    expect(receipt.publication.toString()).toBe(tip(path, 'alice'));
    expect(Coordinate.parse(receipt.coordinate.toString()).toString()).toBe(receipt.coordinate.toString());
    expect(attemptRefs(path)).toEqual([]);
  });

  it('keeps edge.remove after edge.add derived, with no whole-state read', async () => {
    const path = await repository();
    const warp = await open(path);
    const writer = warp.as('alice');

    retained(await writer.execute([intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }), intent.edge.add({ from: 'a', to: 'b', label: 'links' })]));
    const removed = retained(await writer.execute(intent.edge.remove({ from: 'a', to: 'b', label: 'links' })));

    expect(removed.outcome.kind).toBe('derived');
    expect(await materialized(path)).toEqual({ nodes: ['a', 'b'], edges: [] });
  });

  it('retains edge.remove by a writer that did not add the edge, from a later Warp (#1037)', async () => {
    const path = await repository();
    const first = await open(path);
    retained(await first.as('alice').execute([intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }), intent.edge.add({ from: 'a', to: 'b', label: 'links' })]));
    await first.close();
    expect((await materialized(path)).edges).toHaveLength(1);

    const second = await open(path);
    const removed = retained(await second.as('bob').execute(intent.edge.remove({ from: 'a', to: 'b', label: 'links' })));

    expect(removed.outcome.kind).toBe('derived');
    expect(removed.writer).toBe('bob');
    expect(await materialized(path)).toEqual({ nodes: ['a', 'b'], edges: [] });
  });

  it('converges three writers on one Warp, each on its own linear chain', async () => {
    const path = await repository();
    const warp = await open(path);
    for (const writer of ['alice', 'bob', 'carol']) {
      retained(await warp.as(writer).execute(intent.node.add({ subject: `node:${writer}` })));
      retained(await warp.as(writer).execute(intent.property.set({ subject: `node:${writer}`, key: 'title', value: writer })));
    }
    await Promise.all(['alice', 'bob', 'carol'].map(async (writer) => {
      retained(await warp.as(writer).execute(intent.edge.add({ from: `node:${writer}`, to: 'node:alice', label: 'knows' })));
    }));

    expect((await materialized(path)).nodes).toEqual(['node:alice', 'node:bob', 'node:carol']);
    expect((await materialized(path)).edges).toHaveLength(3);
    for (const writer of ['alice', 'bob', 'carol']) {
      expect((await nodeProperties(path, `node:${writer}`))?.['title']).toBe(writer);
    }
    for (const writer of ['alice', 'bob', 'carol']) {
      expect(git(path, ['rev-list', '--count', buildWriterRef(GRAPH, writer)])).toBe('3');
      expect(git(path, ['rev-list', '--count', '--merges', buildWriterRef(GRAPH, writer)])).toBe('0');
    }
  });

  it('survives Git GC and a reopen with its writes and evidence intact', async () => {
    const path = await repository();
    const first = await open(path);
    const receipt = retained(await first.as('alice').execute(intent.node.add({ subject: 'kept' })));
    await first.close();
    git(path, ['gc', '--prune=now', '--quiet']);

    const second = await open(path);
    retained(await second.as('alice').execute(intent.node.add({ subject: 'next' })));

    expect(receipt.publication.toString()).toBe(git(path, ['rev-list', '--max-parents=0', buildWriterRef(GRAPH, 'alice')]));
    expect((await materialized(path)).nodes).toEqual(['kept', 'next']);
  });

  it('reports the entity an entity.add admitted', async () => {
    const path = await repository();
    const warp = await open(path);
    const receipt = retained(await warp.as('alice').execute(intent.entity.addAuto({ namespace: "todo", properties: { title: "one" } })));

    expect(receipt.occurrences).toHaveLength(1);
    expect(receipt.occurrences[0]?.intentIndex).toBe(0);
    expect((await materialized(path)).nodes).toEqual([receipt.occurrences[0]?.subject]);
  });

  it('reports a register race it never observed as plural', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
    const storage = await GitStorage.open({ cwd: path });
    const ports = getDefaultRuntimeHostNodePorts();
    const binding = resolveWarpStorage(storage);
    const other = await openRuntimeHostProduct({
      persistence: binding.history, runtimeStorage: binding.runtimeStorage, graphName: GRAPH, writerId: 'bob',
      codec: ports.codec, crypto: ports.crypto, trustCrypto: ports.trustCrypto, commitMessageCodec: ports.commitMessageCodec,
    });
    await other.patch((patch) => { patch.setProperty('doc', 'title', 'unseen'); });
    await storage.close();

    const raced = retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));

    expect(raced.outcome.kind).toBe('plural');
    expect(raced.outcome.races).toHaveLength(1);
    expect(raced.outcome.races[0]).toMatchObject({ kind: 'register', subject: 'doc', key: 'title', writers: ['bob'], overflow: 0 });
  });
});

describe('the journey as written', () => {
  it('opens the current repository from GitStorage.root', async () => {
    const path = await repository();
    vi.spyOn(process, 'cwd').mockReturnValue(path);
    const access = new TestAccess();
    overrideWithFixedClock(access);
    const warp = await Warp.open(WarpAddress.of(GitStorage.root(), GRAPH), access);

    const receipt = retained(await warp.as('alice').execute(intent.node.add({ subject: 'a' })));
    await warp.close();

    expect(receipt.publication.toString()).toBe(tip(path, 'alice'));
  });

  it('removes a node with attached data under the warn policy, as Runtime does', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }), intent.edge.add({ from: 'a', to: 'b', label: 'to' })]));

    expect(retained(await warp.as('alice').execute(intent.node.remove({ subject: 'a' }))).outcome.kind).toBe('derived');
  });
});

describe('what a blind write observed', () => {
  async function foreignValue(path: string): Promise<void> {
    const storage = await GitStorage.open({ cwd: path });
    const ports = getDefaultRuntimeHostNodePorts();
    const binding = resolveWarpStorage(storage);
    const other = await openRuntimeHostProduct({
      persistence: binding.history, runtimeStorage: binding.runtimeStorage, graphName: GRAPH, writerId: 'bob',
      codec: ports.codec, crypto: ports.crypto, trustCrypto: ports.trustCrypto, commitMessageCodec: ports.commitMessageCodec,
    });
    await other.patch((patch) => { patch.setProperty('doc', 'title', 'unseen'); });
    await storage.close();
  }

  it('keeps a race plural after a refused attempt folded the value nobody read', async () => {
    const path = await repository();
    const access = new TestAccess();
    const warp = await open(path, {}, access);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
    await foreignValue(path);
    let revoke = true;
    const revoking = vi.spyOn(access, 'authorizeWrite').mockImplementation(async (request) => {
      if (revoke && revoking.mock.calls.length === 2) {
        revoke = false;
        return new WarpAccessDenied('not now');
      }
      return new WarpWriteGrant({ authority: `test:${request.writer}`, budget: { records: 99, bytes: 9999, work: 99 } });
    });

    unpublished(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));
    const retry = retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));

    expect(retry.outcome.kind).toBe('plural');
    expect(retry.outcome.races[0]?.writers).toEqual(['bob']);
  });

  it('keeps a race plural when the first attempt was a refused read', async () => {
    const path = await repository();
    const seeded = await open(path);
    retained(await seeded.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
    await seeded.close();
    await foreignValue(path);
    const warp = await open(path);

    unpublished(await warp.as('alice').execute(intent.node.remove({ subject: 'absent' })));

    expect(retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' }))).outcome.kind).toBe('plural');
  });

  it('does not let one writer\'s read count as another writer having seen it', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' }), intent.node.add({ subject: 'x' })]));
    await foreignValue(path);

    retained(await warp.as('carol').execute(intent.node.remove({ subject: 'x' })));

    expect(retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' }))).outcome.kind).toBe('plural');
  });

  it('stays derived for a writer\'s own writes, in sequence', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));

    expect(retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' }))).outcome.kind).toBe('derived');
    expect(retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'three' }))).outcome.kind).toBe('derived');
  });

  it('does not count another writer\'s landed write on this Warp as seen', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));

    const overwrite = retained(await warp.as('bob').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));

    expect(overwrite.outcome.kind).toBe('plural');
    expect(overwrite.outcome.races[0]?.writers).toEqual(['alice']);
  });

  it('binds exactly what it observed when that is less than the retained basis', async () => {
    const path = await repository();
    const warp = await open(path);
    const first = retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
    await foreignValue(path);
    const raced = retained(await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' })));
    await warp.close();

    const writes = await composed(path);
    const resolved = await (await writes.openCustody()).resolve(ObservationCoordinate.parse(raced.coordinate.toString()) as ObservationCoordinate);
    await writes.close();

    const original = resolved as ResolvedObservation;
    const crypto = new NodeCryptoAdapter();
    const observed = await crypto.hash('sha256', textEncode(canonicalStringify({ alice: first.publication.toString() })));
    expect(original.preparation.bindings.evidence.find(({ kind }) => kind === 'dependency')?.digest.hex).toBe(observed);
    expect(git(path, ['cat-file', '-t', original.preparation.bindings.basis])).toBe('tree');
  });
});

describe('refusals before publication', () => {
  it('denies through the access boundary before reading or reserving anything', async () => {
    const path = await repository();
    const warp = await open(path, {}, new TestAccess(new Set(['mallory'])));

    const denied = unpublished(await warp.as('mallory').execute(intent.node.add({ subject: 'x' })));

    expect(denied.cause).toContain('access-denied');
    expect(tip(path, 'mallory')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
    expect(git(path, ['for-each-ref', '--format=%(refname)', `refs/warp/${GRAPH}/cone/`])).toBe('');
  });

  it('refuses an operation over the granted budget', async () => {
    const path = await repository();
    const tight = new (class extends WarpAccessPort {
      override authorizeWrite(): Promise<WarpWriteGrant> {
        return Promise.resolve(new WarpWriteGrant({ authority: 'tight', budget: { records: 1, bytes: 1024, work: 1 } }));
      }
    })();
    const warp = await open(path, {}, tight);

    expect(unpublished(await warp.as('alice').execute([intent.property.set({ subject: 'a', key: 'k', value: 1 }), intent.property.set({ subject: 'b', key: 'k', value: 2 })])).cause).toBe('budget-exhausted');
    expect(unpublished(await warp.as('alice').execute([intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' })])).cause).toBe('budget-exhausted');
    expect(tip(path, 'alice')).toBeNull();
  });

  it('refuses a remove of what is absent', async () => {
    const path = await repository();
    const warp = await open(path);
    const writer = warp.as('alice');

    expect(unpublished(await writer.execute(intent.node.remove({ subject: 'ghost' }))).cause).toContain('not-found');
    expect(unpublished(await writer.execute(intent.edge.remove({ from: 'a', to: 'b', label: 'links' }))).cause).toContain('not-found');
    expect(tip(path, 'alice')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
  });

  it('refuses over a full retention capacity, leaving what was issued', async () => {
    const path = await repository();
    const warp = await open(path, { limit: 1 });

    const first = retained(await warp.as('alice').execute(intent.node.add({ subject: 'one' })));
    const refused = unpublished(await warp.as('alice').execute(intent.node.add({ subject: 'two' })));

    expect(refused.cause).toBe('retention-capacity-exhausted');
    expect(refused.repairHints[0]?.code).toBe('retention_capacity_exhausted');
    expect(tip(path, 'alice')).toBe(first.publication.toString());
    expect(attemptRefs(path)).toEqual([]);
  });

  it('requires an address and an explicit access boundary', async () => {
    const path = await repository();
    const address = WarpAddress.of(GitStorage.at(path), GRAPH);

    await expect(Warp.open(address, {} as WarpAccessPort)).rejects.toMatchObject({ code: 'E_WARP_OPEN_ACCESS' });
    await expect(Warp.open(GRAPH as unknown as WarpAddress, new TestAccess())).rejects.toMatchObject({ code: 'E_WARP_OPEN_ADDRESS' });
    expect(() => WarpAddress.of({} as GitStorage, GRAPH)).toThrow('GitStorage');
    expect(() => WarpAddress.of(GitStorage.root(), 'bad/../name')).toThrow();
    expect(() => GitStorage.at('')).toThrow('path');
  });

  it('stops admitting operations once closed', async () => {
    const path = await repository();
    const warp = await open(path);
    const writer = warp.as('alice');
    retained(await writer.execute(intent.node.add({ subject: 'a' })));

    await warp.close();

    await expect(writer.execute(intent.node.add({ subject: 'b' }))).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  });
});

describe('the write premise is never recaptured', () => {
  /** Runs `during` after a write's premises are bound and before it can arm. */
  function interposing(during: () => Promise<void>): WarpCompositionOverrideOptions {
    return {
      attempts: () => { pending = during(); return globalThis.crypto.randomUUID().replaceAll('-', ''); },
      wrapCustody: (custody) => new Proxy(custody, {
        get(target: ObservationCustodyPort, name: string | symbol) {
          const value = Reflect.get(target, name) as unknown;
          if (name !== 'reserve' || typeof value !== 'function') {
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return async (...args: unknown[]) => {
            await pending;
            return await (value as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      }),
    };
  }
  let pending: Promise<void> = Promise.resolve();

  it('reports a lost race on its own writer as stale, and never retries it', async () => {
    const path = await repository();
    const rival = await open(path);
    let raced = false;
    let rivalCommit = '';
    const warp = await open(path, interposing(async () => {
      if (!raced) {
        raced = true;
        rivalCommit = retained(await rival.as('alice').execute(intent.node.add({ subject: 'rival' }))).publication.toString();
      }
    }));

    const receipt = unpublished(await warp.as('alice').execute(intent.node.add({ subject: 'mine' })));

    expect(receipt.cause).toBe('stale-predecessor');
    expect(tip(path, 'alice')).toBe(rivalCommit);
    expect(attemptRefs(path)).toEqual([]);
    expect((await materialized(path)).nodes).toEqual(['rival']);
  });

  it('publishes independently of an unrelated writer that advanced meanwhile', async () => {
    const path = await repository();
    const rival = await open(path);
    let raced = false;
    const warp = await open(path, interposing(async () => {
      if (!raced) {
        raced = true;
        retained(await rival.as('bob').execute(intent.node.add({ subject: 'bobs' })));
      }
    }));

    const receipt = retained(await warp.as('alice').execute(intent.node.add({ subject: 'alices' })));
    const headAfter = git(path, ['rev-parse', `refs/warp/${GRAPH}/cone/head`]);
    await warp.close();
    const writes = await composed(path);
    const original = await (await writes.openCustody()).resolve(ObservationCoordinate.parse(receipt.coordinate.toString()) as ObservationCoordinate) as ResolvedObservation;
    await writes.close();

    expect(original.preparation.bindings.basis).not.toBe(headAfter);
    expect(git(path, ['ls-tree', '--name-only', original.preparation.bindings.basis])).toContain('frontier');
    expect(original.preparation.bindings.writePremise?.predecessor).toBeNull();
    expect(git(path, ['log', '-1', '--format=%P', receipt.publication.toString()])).toBe('');
    expect((await materialized(path)).nodes).toEqual(['alices', 'bobs']);
  });
});

describe('uncertainty after permission', () => {
  it('reports indeterminate when a publication fails with nothing landed, until the chain decides', async () => {
    const path = await repository();
    const warp = await open(path);
    const writer = warp.as('alice');
    retained(await writer.execute(intent.node.add({ subject: 'first' })));
    const append = vi.spyOn(CborPatchJournalAdapter.prototype, 'appendPatch').mockRejectedValueOnce(new Error('disk went away'));

    const receipt = indeterminate(await writer.execute(intent.node.add({ subject: 'second' })));

    expect(receipt.requirement).toBe('publication-unresolved');
    expect(attemptRefs(path)).toHaveLength(1);
    expect(indeterminate(await writer.reconcile(receipt.attempt)).requirement).toBe('publication-unresolved');
    append.mockRestore();

    retained(await writer.execute(intent.node.add({ subject: 'third' })));
    retained(await writer.execute(intent.node.add({ subject: 'fourth' })));
    retained(await writer.execute(intent.node.add({ subject: 'fifth' })));

    expect(unpublished(await writer.reconcile(receipt.attempt)).cause).toBe('stale-predecessor');
    expect(unpublished(await writer.reconcile(receipt.attempt)).cause).toBe('stale-predecessor');
    expect(attemptRefs(path)).toEqual([]);
    expect((await materialized(path)).nodes).toEqual(['fifth', 'first', 'fourth', 'third']);
  });

  it('keeps the answer to an indeterminate write for its caller, across a reopen', async () => {
    const path = await repository();
    const warp = await open(path);
    const original = CborPatchJournalAdapter.prototype.appendPatch;
    vi.spyOn(CborPatchJournalAdapter.prototype, 'appendPatch').mockImplementationOnce(async function lost(this: CborPatchJournalAdapter, request) {
      await original.call(this, request);
      vi.spyOn(WritePublicationProbe.prototype, 'locate').mockRejectedValueOnce(new Error('chain unreadable'));
      throw new Error('acknowledgement lost');
    });

    const receipt = indeterminate(await warp.as('alice').execute(intent.node.add({ subject: 'landed' })));
    const landed = tip(path, 'alice');
    await warp.close();

    const reopened = await open(path);
    expect(attemptRefs(path)).toHaveLength(1);
    expect(await reopened.as('bob').reconcile(receipt.attempt)).toBeNull();
    retained(await reopened.as('alice').execute(intent.node.add({ subject: 'later' })));
    retained(await reopened.as('alice').execute(intent.node.add({ subject: 'later still' })));

    const answered = retained(await reopened.as('alice').reconcile(receipt.attempt));

    expect(answered.publication.toString()).toBe(landed);
    const again = retained(await reopened.as('alice').reconcile(receipt.attempt));
    expect(again.publication.toString()).toBe(landed);
    expect(again.coordinate.toString()).toBe(answered.coordinate.toString());
  });

  it('recognises its own publication when the acknowledgement was lost', async () => {
    const path = await repository();
    const warp = await open(path);
    const original = CborPatchJournalAdapter.prototype.appendPatch;
    vi.spyOn(CborPatchJournalAdapter.prototype, 'appendPatch').mockImplementationOnce(async function lost(this: CborPatchJournalAdapter, request) {
      await original.call(this, request);
      throw new Error('acknowledgement lost');
    });

    const receipt = retained(await warp.as('alice').execute(intent.node.add({ subject: 'landed' })));

    expect(receipt.publication.toString()).toBe(tip(path, 'alice'));
    expect(attemptRefs(path)).toEqual([]);
  });

  it('reports unretained, not unapplied, when settlement fails, and a reopen finishes it', async () => {
    const path = await repository();
    let failing = true;
    const warp = await open(path, {
      wrapCustody: (custody) => new Proxy(custody, {
        get(target: ObservationCustodyPort, name: string | symbol) {
          const value = Reflect.get(target, name) as unknown;
          if (name === 'settle' && failing) {
            return () => Promise.resolve(new CustodyIndeterminate(new Error('store went away')));
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    });

    const receipt = await warp.as('alice').execute(intent.node.add({ subject: 'landed' }));

    if (!(receipt instanceof UnretainedWriteReceipt) || receipt.attempt === null) {
      throw new Error('Expected a repeatable unretained receipt');
    }
    expect(attemptRefs(path)).toHaveLength(1);
    expect((await materialized(path)).nodes).toEqual(['landed']);
    failing = false;
    await warp.close();

    const reopened = await open(path);
    expect(attemptRefs(path)).toHaveLength(1);
    const finished = retained(await reopened.as('alice').reconcile(receipt.attempt));

    expect(finished.publication.toString()).toBe(receipt.publication.toString());
    expect(attemptRefs(path)).toEqual([]);
    expect((await materialized(path)).nodes).toEqual(['landed']);
  });

  /**
   * Oracle: the swept path of #1125, probe N4a of #1113. Under the 2026-12-02 ruling (#1074) the
   * sweep keeps the final outcome, so the swept attempt answers its retained receipt, not null.
   */
  it('answers the kept final outcome after a published attempt whose reported mark was not saved is swept (#1125, #1074)', async () => {
    const path = await repository();
    const marking = vi.spyOn(GitWriteAttemptJournalAdapter.prototype, 'markReported')
      .mockRejectedValue(new Error('a lock on the attempt ref outlasted the retries'));
    const warp = await open(path, { wrapCustody: crashingAt('settle') });
    const receipt = await warp.as('alice').execute(intent.node.add({ subject: 'landed' }));
    if (!(receipt instanceof UnretainedWriteReceipt) || receipt.attempt === null) {
      throw new Error('Expected a repeatable unretained receipt');
    }
    await warp.close();
    expect(marking).toHaveBeenCalledOnce();
    marking.mockRestore();

    const swept = await openSwept(path);

    expect(attemptRefs(path)).toEqual([]);
    const answered = retained(await swept.as('alice').reconcile(receipt.attempt));
    expect(answered.publication.toString()).toBe(receipt.publication.toString());
    expect(retained(await swept.as('alice').reconcile(receipt.attempt)).coordinate.toString()).toBe(answered.coordinate.toString());
    expect(tip(path, 'alice')).toBe(receipt.publication.toString());
    expect((await materialized(path)).nodes).toEqual(['landed']);
  });
});

describe('recovery on the first granted write', () => {
  it('leaves a young unarmed attempt alone, then frees its slot once it is old', async () => {
    const path = await repository();
    let now = 1_000;
    const clock = () => now;
    const crashed = await open(path, { limit: 1, clock, wrapCustody: crashingAt('arm') });
    expect(unpublished(await crashed.as('alice').execute(intent.node.add({ subject: 'never' }))).cause).toBe('retention-unavailable');
    await crashed.close();

    const young = await open(path, { limit: 1, clock });
    expect(unpublished(await young.as('alice').execute(intent.node.add({ subject: 'full' }))).cause).toBe('retention-capacity-exhausted');
    expect(attemptRefs(path)).toHaveLength(1);
    await young.close();

    now += 2 * 60 * 60 * 1000;
    const old = await open(path, { limit: 1, clock });
    expect(attemptRefs(path)).toHaveLength(1);

    retained(await old.as('alice').execute(intent.node.add({ subject: 'fits' })));
    expect(attemptRefs(path)).toEqual([]);
  });

  it('skips a saved record it cannot decode, leaving it for an operator', async () => {
    const path = await repository();
    await (await open(path)).close();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, encoding: 'utf8', input: 'not a record' }).trim();
    git(path, ['update-ref', `${buildWriteAttemptsPrefix(GRAPH)}${'a'.repeat(32)}`, blob]);

    let now = 1_000;
    const clock = (): number => now;
    const crashed = await open(path, { clock, wrapCustody: crashingAt('arm') });
    unpublished(await crashed.as('alice').execute(intent.node.add({ subject: 'never' })));
    await crashed.close();
    now += 2 * 60 * 60 * 1000;

    const warp = await open(path, { clock });
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'unaffected' })));

    expect(attemptRefs(path)).toEqual([`${buildWriteAttemptsPrefix(GRAPH)}${'a'.repeat(32)}`]);
  });
});
