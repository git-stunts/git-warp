import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  CompletedObservationReceipt,
  GitStorage,
  ObserverIdentity,
  Optic,
  OpticReading,
  Purpose,
  ReadBudget,
  ReplicaIdentity,
  RetainedWriteReceipt,
  UnpublishedWriteReceipt,
  Warp,
  WarpAccessDenied,
  WarpAccessPort,
  WarpAddress,
  WarpReadGrant,
  WarpWriteGrant,
  type WarpReadRequest,
  type WarpWriteRequest,
} from '../../../index.ts';

const GRAPH = 'tasks';
const READER = ObserverIdentity.of('person', 'local');
const DISPLAY = Purpose.of(GRAPH, 'display', 1);
const REPLICA_HEX = /^[0-9a-f]{32}$/u;
const FUZZ_SEED = 0x1452beef;

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function gitEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Spec Runner',
    GIT_AUTHOR_EMAIL: 'spec@example.invalid',
    GIT_COMMITTER_NAME: 'Spec Runner',
    GIT_COMMITTER_EMAIL: 'spec@example.invalid',
  };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
  }).trim();
}

function writerRefs(cwd: string): string[] {
  const output = git(cwd, ['for-each-ref', '--format=%(refname)', `refs/warp/${GRAPH}/writers/`]);
  return output.length === 0 ? [] : output.split('\n');
}

async function readTitle(warp: Warp, subject: string): Promise<string | null> {
  const observation = await Optic(warp.forObserver(READER))
    .forPurpose(DISPLAY)
    .node(subject)
    .prop('title')
    .read();
  const readings = await Array.fromAsync(observation);
  expect(await observation.receipt).toBeInstanceOf(CompletedObservationReceipt);
  const first = readings[0];
  return first instanceof OpticReading && typeof first.value === 'string' ? first.value : null;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

class RecordingDenyAccess extends WarpAccessPort {
  readonly seenActors: string[] = [];

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant | WarpAccessDenied> {
    this.seenActors.push(request.actor);
    return Promise.resolve(new WarpAccessDenied('writes denied'));
  }

  override authorizeRead(_request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    return Promise.resolve(new WarpReadGrant({
      authority: 'test:read',
      budget: ReadBudget.of({ records: 32, bytes: 16_384, work: 128 }),
    }));
  }
}

describe('Warp persistent clone-local replica identity (#1452)', () => {
  it('isolates offline writes across two clones, a linked worktree, and a bare repo and converges cleanly', async () => {
    const root = await makeTempDir('warp-replica-multi-');
    const hub = join(root, 'hub.git');
    const cloneA = join(root, 'clone-a');
    const cloneB = join(root, 'clone-b');
    const worktreeA = join(root, 'worktree-a');
    const bare = join(root, 'bare.git');
    const bareSpace = join(root, 'bare-space ');

    git(root, ['init', '--bare', '--quiet', hub]);
    git(root, ['clone', '--quiet', hub, cloneA]);
    git(cloneA, ['commit', '--quiet', '--allow-empty', '-m', 'seed branch for worktree']);
    git(cloneA, ['push', '--quiet', 'origin', 'HEAD']);
    git(root, ['clone', '--quiet', hub, cloneB]);
    git(cloneA, ['worktree', 'add', '--quiet', '-b', 'wt-branch', worktreeA]);
    git(root, ['init', '--bare', '--quiet', bare]);
    git(root, ['init', '--bare', '--quiet', bareSpace]);

    const warpA = await Warp.openLocal(GRAPH, { at: cloneA });
    const warpB = await Warp.openLocal(GRAPH, { at: cloneB });
    const warpWT = await Warp.openLocal(GRAPH, { at: worktreeA });
    const warpBare = await Warp.openLocal(GRAPH, { at: bare });
    const warpBareSpace = await Warp.openLocal(GRAPH, { at: bareSpace });

    let replicaA = '';
    let replicaB = '';
    let replicaWT = '';
    let replicaBare = '';
    let replicaBareSpace = '';

    try {
      const rA = await warpA.as('james').execute(intent.entity.add({ subject: 'task:a', properties: { title: 'From A' } }));
      const rB = await warpB.as('james').execute(intent.entity.add({ subject: 'task:b', properties: { title: 'From B' } }));
      const rWT = await warpWT.as('james').execute(intent.entity.add({ subject: 'task:wt', properties: { title: 'From WT' } }));
      const rBare = await warpBare.as('james').execute(intent.entity.add({ subject: 'task:bare', properties: { title: 'From Bare' } }));
      const rBareSpace = await warpBareSpace.as('james').execute(intent.entity.add({ subject: 'task:space', properties: { title: 'From Bare Space' } }));

      for (const receipt of [rA, rB, rWT, rBare, rBareSpace]) {
        expect(receipt).toBeInstanceOf(RetainedWriteReceipt);
        expect(receipt.actor).toBe('james');
        expect(receipt.replica).toMatch(REPLICA_HEX);
        expect(receipt.writerIdentity).toBeInstanceOf(ReplicaIdentity);
        expect(receipt.writer).toBe(`james--${receipt.replica ?? ''}`);
      }
      replicaA = rA.replica ?? '';
      replicaB = rB.replica ?? '';
      replicaWT = rWT.replica ?? '';
      replicaBare = rBare.replica ?? '';
      replicaBareSpace = rBareSpace.replica ?? '';
    } finally {
      await Promise.all([warpA.close(), warpB.close(), warpWT.close(), warpBare.close(), warpBareSpace.close()]);
    }

    expect(new Set([replicaA, replicaB, replicaWT, replicaBare, replicaBareSpace]).size).toBe(5);

    // Verify independent $GIT_DIR/warp/replica-id files, including trailing-space bare directory name.
    const wtGitDir = git(worktreeA, ['rev-parse', '--git-dir']);
    expect((await readFile(join(cloneA, '.git', 'warp', 'replica-id'), 'utf8')).trim()).toBe(replicaA);
    expect((await readFile(join(cloneB, '.git', 'warp', 'replica-id'), 'utf8')).trim()).toBe(replicaB);
    expect((await readFile(join(wtGitDir, 'warp', 'replica-id'), 'utf8')).trim()).toBe(replicaWT);
    expect((await readFile(join(bare, 'warp', 'replica-id'), 'utf8')).trim()).toBe(replicaBare);
    expect((await readFile(join(bareSpace, 'warp', 'replica-id'), 'utf8')).trim()).toBe(replicaBareSpace);

    // Reopening cloneA reuses the persisted replica ID.
    const reopenedA = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      const again = await reopenedA.as('james').execute(intent.entity.add({ subject: 'task:a2', properties: { title: 'From A again' } }));
      expect(again).toBeInstanceOf(RetainedWriteReceipt);
      expect(again.replica).toBe(replicaA);
    } finally {
      await reopenedA.close();
    }

    // Exchange writer refs across hub using non-force refspecs to strictly prove zero non-fast-forward conflicts (F-6).
    const refspec = `refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`;
    git(cloneA, ['push', '--quiet', 'origin', refspec]);
    git(cloneB, ['push', '--quiet', 'origin', refspec]);
    git(cloneA, ['fetch', '--quiet', 'origin', refspec]);
    git(cloneB, ['fetch', '--quiet', 'origin', refspec]);

    const refsA = writerRefs(cloneA);
    expect(refsA).toHaveLength(3);
    for (const ref of refsA) {
      expect(ref).not.toContain('~');
      git(cloneA, ['check-ref-format', ref]);
      const segment = ref.slice(`refs/warp/${GRAPH}/writers/`.length);
      git(cloneA, ['check-ref-format', '--branch', segment]);
    }

    // Both clones converge to the exact same task set.
    const verifyA = await Warp.openLocal(GRAPH, { at: cloneA });
    const verifyB = await Warp.openLocal(GRAPH, { at: cloneB });
    try {
      for (const [id, title] of [['task:a', 'From A'], ['task:a2', 'From A again'], ['task:b', 'From B'], ['task:wt', 'From WT']] as const) {
        expect(await readTitle(verifyA, id)).toBe(title);
        expect(await readTitle(verifyB, id)).toBe(title);
      }
    } finally {
      await Promise.all([verifyA.close(), verifyB.close()]);
    }
  });

  it('encodes actors with spaces, slashes, dots, tildes, uppercase, and UTF-8 into valid Git refs and passes seeded git check-ref-format fuzzing', async () => {
    const repo = await makeTempDir('warp-replica-actors-');
    git(repo, ['init', '--quiet']);

    const specialActors = [
      'Alice Smith',
      'team/bot',
      '.leading',
      'trailing.',
      'a..b',
      'a~1',
      'a.lock',
      '@{0}',
      'élan',
    ];

    const warp = await Warp.openLocal(GRAPH, { at: repo });
    try {
      for (let i = 0; i < specialActors.length; i += 1) {
        const actor = specialActors[i]!;
        const authored = warp.as(actor);
        expect(authored.actor).toBe(actor);
        const receipt = await authored.execute(intent.node.add({ subject: `n:${i}` }));
        expect(receipt).toBeInstanceOf(RetainedWriteReceipt);
        expect(receipt.actor).toBe(actor);
        expect(receipt.writerIdentity?.actor).toBe(actor);
        expect(receipt.writer).not.toContain('~');
        expect(ReplicaIdentity.parseWriterId(receipt.writer)?.actor).toBe(actor);
        git(repo, ['check-ref-format', `refs/warp/${GRAPH}/writers/${receipt.writer}`]);
        git(repo, ['check-ref-format', '--branch', receipt.writer]);
      }

      // Authorized attempts, reconcile, and stage all resolve through the replica writer ID.
      const aliceHandle = warp.as('Alice Smith');
      const attempts = await aliceHandle.attempts();
      expect(Array.isArray(attempts)).toBe(true);
      const firstAttempt = Array.isArray(attempts) ? attempts[0] : undefined;
      expect(firstAttempt).toMatch(REPLICA_HEX);
      const reconciled = await aliceHandle.reconcile(firstAttempt ?? '');
      expect(reconciled).toBeInstanceOf(RetainedWriteReceipt);
      expect(reconciled?.actor).toBe('Alice Smith');
      expect(reconciled?.writerIdentity?.actor).toBe('Alice Smith');
      expect(await aliceHandle.reconcile('0'.repeat(32))).toBeNull();
      const staged = await aliceHandle.stage('hello replica staging');
      expect(staged).not.toBeInstanceOf(WarpAccessDenied);
    } finally {
      await warp.close();
    }

    // Deterministic seeded fuzz verified directly by real `git check-ref-format`.
    const alphabet = [
      ...'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      '.', '-', '_', ' ', '/', '~', '^', ':', '?', '*', '[', '\\', '@', '{', '}', 'é',
    ];
    const next = mulberry32(FUZZ_SEED);
    const replica = '0123456789abcdef0123456789abcdef';
    for (let i = 0; i < 100; i += 1) {
      const len = 1 + Math.floor(next() * 5);
      let actor = '';
      for (let j = 0; j < len; j += 1) {
        actor += alphabet[Math.floor(next() * alphabet.length)] ?? 'a';
      }
      const identity = ReplicaIdentity.create(actor, replica);
      expect(identity.writer, `seed=0x${FUZZ_SEED.toString(16)} i=${i} actor=${JSON.stringify(actor)}`).not.toContain('~');
      git(repo, ['check-ref-format', `refs/warp/${GRAPH}/writers/${identity.writer}`]);
      git(repo, ['check-ref-format', '--branch', identity.writer]);
    }
  });

  it('rotates a byte-copied repository replica ID on direct-ref fetch divergence (Signal A) and remote-tracking divergence (Signal B)', async () => {
    const root = await makeTempDir('warp-replica-copy-');
    const hub = join(root, 'hub.git');
    const cloneA = join(root, 'clone-a');
    const copyDirect = join(root, 'copy-direct');
    const copyRemote = join(root, 'copy-remote');

    git(root, ['init', '--bare', '--quiet', hub]);
    git(root, ['clone', '--quiet', hub, cloneA]);

    // Seed initial write in cloneA.
    let initialReplica = '';
    const warpA1 = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      const seed = await warpA1.as('james').execute(intent.node.add({ subject: 'task:seed' }));
      expect(seed).toBeInstanceOf(RetainedWriteReceipt);
      initialReplica = seed.replica ?? '';
    } finally {
      await warpA1.close();
    }
    expect(initialReplica).toMatch(REPLICA_HEX);

    // Byte-copy cloneA into copyDirect and copyRemote (simulating `cp -r`).
    await cp(cloneA, copyDirect, { recursive: true });
    await cp(cloneA, copyRemote, { recursive: true });

    // CloneA writes a second commit and pushes to hub.
    const warpA2 = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      const second = await warpA2.as('james').execute(intent.node.add({ subject: 'task:a2' }));
      expect(second).toBeInstanceOf(RetainedWriteReceipt);
      expect(second.replica).toBe(initialReplica);
    } finally {
      await warpA2.close();
    }
    git(cloneA, ['push', '--quiet', 'origin', `+refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`]);

    // Signal A: copyDirect fetches direct writer refs (moving its own james--R1 tip ahead of published tip record).
    git(copyDirect, ['fetch', '--quiet', 'origin', `+refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`]);
    const warpDirect = await Warp.openLocal(GRAPH, { at: copyDirect });
    try {
      const rotated = await warpDirect.as('james').execute(intent.node.add({ subject: 'task:direct' }));
      expect(rotated).toBeInstanceOf(RetainedWriteReceipt);
      expect(rotated.replica).toMatch(REPLICA_HEX);
      expect(rotated.replica).not.toBe(initialReplica);
      expect((await readFile(join(copyDirect, '.git', 'warp', 'replica-id'), 'utf8')).trim()).toBe(rotated.replica);

      // F-2: Pre-rotation and post-rotation attempts are both visible and reconcile with their own replica IDs.
      const jamesAttempts = await warpDirect.as('james').attempts();
      expect(Array.isArray(jamesAttempts)).toBe(true);
      expect(jamesAttempts).toHaveLength(2);
      const [preRotation = '', postRotation = ''] = Array.isArray(jamesAttempts) ? jamesAttempts : [];
      expect((await warpDirect.as('james').reconcile(preRotation))?.replica).toBe(initialReplica);
      expect((await warpDirect.as('james').reconcile(postRotation))?.replica).toBe(rotated.replica);
    } finally {
      await warpDirect.close();
    }

    // F-7: Cross-actor `cp -r` divergence: copyCross fetches cloneA's `james--R1`, then writes as `bob` -> must rotate!
    const copyCross = join(root, 'copy-cross');
    await cp(cloneA, copyCross, { recursive: true });
    // Advance cloneA as `james` again and push, then fetch into copyCross.
    const warpACross = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      expect(await warpACross.as('james').execute(intent.node.add({ subject: 'task:cross-seed' })))
        .toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpACross.close();
    }
    git(cloneA, ['push', '--quiet', 'origin', `refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`]);
    git(copyCross, ['fetch', '--quiet', 'origin', `refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`]);
    const warpCross = await Warp.openLocal(GRAPH, { at: copyCross });
    try {
      const bobRotated = await warpCross.as('bob').execute(intent.node.add({ subject: 'task:bob-cross' }));
      expect(bobRotated).toBeInstanceOf(RetainedWriteReceipt);
      expect(bobRotated.actor).toBe('bob');
      expect(bobRotated.replica).toMatch(REPLICA_HEX);
      expect(bobRotated.replica).not.toBe(initialReplica);
      expect((await readFile(join(copyCross, '.git', 'warp', 'replica-id'), 'utf8')).trim()).toBe(bobRotated.replica);
    } finally {
      await warpCross.close();
    }

    // Signal B: copyRemote writes offline first (keeping same tip as published-tips.json), then fetches into refs/remotes/origin/...
    const warpRemote1 = await Warp.openLocal(GRAPH, { at: copyRemote });
    try {
      const offline = await warpRemote1.as('james').execute(intent.node.add({ subject: 'task:remote-offline' }));
      expect(offline).toBeInstanceOf(RetainedWriteReceipt);
      expect(offline.replica).toBe(initialReplica);
    } finally {
      await warpRemote1.close();
    }
    git(copyRemote, ['fetch', '--quiet', 'origin', `+refs/warp/${GRAPH}/writers/*:refs/remotes/origin/warp/${GRAPH}/writers/*`]);
    const warpRemote2 = await Warp.openLocal(GRAPH, { at: copyRemote });
    try {
      const rotated = await warpRemote2.as('james').execute(intent.node.add({ subject: 'task:remote-after-fetch' }));
      expect(rotated).toBeInstanceOf(RetainedWriteReceipt);
      expect(rotated.replica).toMatch(REPLICA_HEX);
      expect(rotated.replica).not.toBe(initialReplica);
      expect((await readFile(join(copyRemote, '.git', 'warp', 'replica-id'), 'utf8')).trim()).toBe(rotated.replica);
    } finally {
      await warpRemote2.close();
    }

    // Signal B with a slash-containing remote name (`team/origin`) also detects divergence!
    const copySlashRemote = join(root, 'copy-slash-remote');
    await cp(cloneA, copySlashRemote, { recursive: true });
    git(copySlashRemote, ['remote', 'add', 'team/origin', hub]);
    const warpSlash1 = await Warp.openLocal(GRAPH, { at: copySlashRemote });
    try {
      expect(await warpSlash1.as('james').execute(intent.node.add({ subject: 'task:slash-offline' })))
        .toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpSlash1.close();
    }
    const warpASlash = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      expect(await warpASlash.as('james').execute(intent.node.add({ subject: 'task:slash-upstream' })))
        .toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpASlash.close();
    }
    git(cloneA, ['push', '--quiet', 'origin', `refs/warp/${GRAPH}/writers/*:refs/warp/${GRAPH}/writers/*`]);
    git(copySlashRemote, ['fetch', '--quiet', 'team/origin', `+refs/warp/${GRAPH}/writers/*:refs/remotes/team/origin/warp/${GRAPH}/writers/*`]);
    const warpSlash2 = await Warp.openLocal(GRAPH, { at: copySlashRemote });
    try {
      const slashRotated = await warpSlash2.as('james').execute(intent.node.add({ subject: 'task:slash-rotated' }));
      expect(slashRotated).toBeInstanceOf(RetainedWriteReceipt);
      expect(slashRotated.replica).toMatch(REPLICA_HEX);
      expect(slashRotated.replica).not.toBe(initialReplica);
    } finally {
      await warpSlash2.close();
    }

    // Non-diverged cloneA fetching its own remote-tracking ref MUST NOT rotate its replica ID.
    git(cloneA, ['fetch', '--quiet', 'origin', `+refs/warp/${GRAPH}/writers/*:refs/remotes/origin/warp/${GRAPH}/writers/*`]);
    const warpA3 = await Warp.openLocal(GRAPH, { at: cloneA });
    try {
      const third = await warpA3.as('james').execute(intent.node.add({ subject: 'task:a3' }));
      expect(third).toBeInstanceOf(RetainedWriteReceipt);
      expect(third.replica).toBe(initialReplica);
      // Writing again while remote-tracking ref is a strict ancestor also keeps initialReplica.
      const fourth = await warpA3.as('james').execute(intent.node.add({ subject: 'task:a4' }));
      expect(fourth).toBeInstanceOf(RetainedWriteReceipt);
      expect(fourth.replica).toBe(initialReplica);
    } finally {
      await warpA3.close();
    }
  });

  it('converges cleanly on one replica ID under concurrent first-write races and preserves both tips on follow-up writes (F-3, F-5)', async () => {
    const repo = await makeTempDir('warp-replica-race-');
    git(repo, ['init', '--quiet']);

    const warp1 = await Warp.openLocal(GRAPH, { at: repo });
    const warp2 = await Warp.openLocal(GRAPH, { at: repo });
    try {
      const [first, second] = await Promise.all([
        warp1.as('alice').execute(intent.node.add({ subject: 'task:race-1' })),
        warp2.as('bob').execute(intent.node.add({ subject: 'task:race-2' })),
      ]);
      expect(first).toBeInstanceOf(RetainedWriteReceipt);
      expect(second).toBeInstanceOf(RetainedWriteReceipt);
      expect(first.replica).toMatch(REPLICA_HEX);
      expect(second.replica).toBe(first.replica);
      const initialReplica = first.replica ?? '';
      const stored = (await readFile(join(repo, '.git', 'warp', 'replica-id'), 'utf8')).trim();
      expect(stored).toBe(initialReplica);

      // F-3: Follow-up writes from both actors must retain initialReplica (no lost update across disjoint tip files).
      const aliceNext = await warp1.as('alice').execute(intent.node.add({ subject: 'task:race-3' }));
      const bobNext = await warp2.as('bob').execute(intent.node.add({ subject: 'task:race-4' }));
      expect(aliceNext).toBeInstanceOf(RetainedWriteReceipt);
      expect(bobNext).toBeInstanceOf(RetainedWriteReceipt);
      expect(aliceNext.replica).toBe(initialReplica);
      expect(bobNext.replica).toBe(initialReplica);
    } finally {
      await Promise.all([warp1.close(), warp2.close()]);
    }
  });

  it('keeps $GIT_DIR/warp/replica-id uncreated on open, as(), and denied calls, and fails cleanly when $GIT_DIR/warp is unwritable', async () => {
    const repo = await makeTempDir('warp-replica-lazy-');
    git(repo, ['init', '--quiet']);
    const replicaPath = join(repo, '.git', 'warp', 'replica-id');

    const local = await Warp.openLocal(GRAPH, { at: repo });
    try {
      const handle = local.as('james');
      expect(await handle.attempts()).toEqual([]);
      expect(await handle.reconcile('0'.repeat(32))).toBeNull();
      expect(await fileExists(replicaPath)).toBe(false);
    } finally {
      await local.close();
    }

    const denyAccess = new RecordingDenyAccess();
    const policyWarp = await Warp.open(WarpAddress.of(GitStorage.at(repo), GRAPH), denyAccess, { replicaIsolation: true });
    try {
      const denied = await policyWarp.as('Alice Smith').execute(intent.node.add({ subject: 'task:denied' }));
      expect(denied).toBeInstanceOf(UnpublishedWriteReceipt);
      expect(denied.actor).toBe('Alice Smith');
      expect(denied.replica).toBeNull();
      expect(await policyWarp.as('Alice Smith').attempts()).toBeInstanceOf(WarpAccessDenied);
      expect(await policyWarp.as('Alice Smith').reconcile('0'.repeat(32))).toBeNull();
      expect(await policyWarp.as('Alice Smith').stage('hello')).toBeInstanceOf(WarpAccessDenied);
      expect(denyAccess.seenActors).toEqual(['Alice Smith', 'Alice Smith', 'Alice Smith', 'Alice Smith']);
      expect(await fileExists(replicaPath)).toBe(false);
    } finally {
      await policyWarp.close();
    }

    // Block $GIT_DIR/warp by placing a regular file there (fails even when running as root in Docker).
    await writeFile(join(repo, '.git', 'warp'), 'blocked-not-a-directory', 'utf8');
    const blocked = await Warp.openLocal(GRAPH, { at: repo });
    try {
      await expect(blocked.as('james').execute(intent.node.add({ subject: 'task:blocked' })))
        .rejects.toMatchObject({ code: 'E_REPLICA_ID_STORAGE' });
      expect(writerRefs(repo)).toEqual([]);
    } finally {
      await blocked.close();
    }

    // Also verify a directory at $GIT_DIR/warp/replica-id fails cleanly before publishing.
    const repoDirBlock = await makeTempDir('warp-replica-dirblock-');
    git(repoDirBlock, ['init', '--quiet']);
    await mkdir(join(repoDirBlock, '.git', 'warp', 'replica-id'), { recursive: true });
    const dirBlocked = await Warp.openLocal(GRAPH, { at: repoDirBlock });
    try {
      await expect(dirBlocked.as('james').execute(intent.node.add({ subject: 'task:dirblocked' })))
        .rejects.toMatchObject({ code: 'E_REPLICA_ID_STORAGE' });
      expect(writerRefs(repoDirBlock)).toEqual([]);
    } finally {
      await dirBlocked.close();
    }
  });
});
