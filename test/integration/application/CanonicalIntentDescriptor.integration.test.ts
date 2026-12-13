import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ObserverIdentity,
  Optic,
  OpticEdgeReading,
  OpticReading,
  Purpose,
  RetainedWriteReceipt,
  UnpublishedWriteReceipt,
  Warp,
} from '../../../index.ts';
import Intent, { type IntentDescriptor } from '../../../src/domain/api/Intent.ts';
import { CANONICAL_INTENT_SCHEMA } from '../../../src/domain/api/UnsetMarker.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';

const READER = ObserverIdentity.of('person', 'local');
const DISPLAY = Purpose.of('tasks', 'display', 1);

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })),
  );
});

async function makeGitRepo(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  directories.push(dir);
  execFileSync('git', ['init', '--quiet'], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  return dir;
}

function listWarpRefs(repo: string): string[] {
  const out = execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/warp/'], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
  return out.length === 0 ? [] : out.split('\n');
}

async function readNodeProp(warp: Warp, subject: string, key: string): Promise<OpticReading> {
  const obs = await Optic(warp.forObserver(READER))
    .forPurpose(DISPLAY)
    .node(subject)
    .prop(key)
    .read();
  let found: OpticReading | null = null;
  for await (const answer of obs) {
    if (answer instanceof OpticReading) {
      found = answer;
    }
  }
  await obs.receipt;
  if (found === null) {
    throw new Error(`Expected OpticReading for ${subject}.${key}`);
  }
  return found;
}

async function readNodePresence(warp: Warp, subject: string): Promise<OpticReading> {
  const obs = await Optic(warp.forObserver(READER))
    .forPurpose(DISPLAY)
    .node(subject)
    .read();
  let found: OpticReading | null = null;
  for await (const answer of obs) {
    if (answer instanceof OpticReading) {
      found = answer;
    }
  }
  await obs.receipt;
  if (found === null) {
    throw new Error(`Expected OpticReading for ${subject}`);
  }
  return found;
}

async function readEdgePresence(warp: Warp, from: string, to: string, label: string): Promise<OpticEdgeReading> {
  const obs = await Optic(warp.forObserver(READER))
    .forPurpose(DISPLAY)
    .edge(from, to, label)
    .read();
  let found: OpticEdgeReading | null = null;
  for await (const answer of obs) {
    if (answer instanceof OpticEdgeReading) {
      found = answer;
    }
  }
  await obs.receipt;
  if (found === null) {
    throw new Error(`Expected OpticEdgeReading for ${from}-${label}->${to}`);
  }
  return found;
}

describe('Canonical IntentDescriptor integration (#1451)', () => {
  it('admits plain JSON-cloned and structuredCloned Wesley-style descriptors and refuses malformed schemas before touching Git', async () => {
    const repo = await makeGitRepo('warp-1451-plain-');
    const warp = await Warp.openLocal('tasks', { at: repo });
    try {
      await expect(
        warp.as('planner').execute(
          // @ts-expect-error Exercise runtime rejection of unknown schema
          { schema: 'git-warp.intent/v99', kind: 'node.create', id: 'task:bad' },
        ),
      ).rejects.toThrow(WarpError);
      expect(listWarpRefs(repo)).toEqual([]);

      const plainCreate: IntentDescriptor = JSON.parse(JSON.stringify({
        schema: CANONICAL_INTENT_SCHEMA,
        kind: 'node.create',
        id: 'task:wesley',
        props: { title: 'Generate contracts', status: 'todo' },
      }));
      const plainPatch: IntentDescriptor = globalThis.structuredClone({
        schema: CANONICAL_INTENT_SCHEMA,
        kind: 'node.patch',
        id: 'task:wesley',
        props: { owner: 'james', status: 'active' },
      });

      const created = await warp.as('planner').execute(plainCreate);
      expect(created).toBeInstanceOf(RetainedWriteReceipt);
      expect(created.publicationStatus).toBe('published');

      const patched = await warp.as('james').execute(plainPatch);
      expect(patched).toBeInstanceOf(RetainedWriteReceipt);

      expect((await readNodeProp(warp, 'task:wesley', 'title')).value).toBe('Generate contracts');
      expect((await readNodeProp(warp, 'task:wesley', 'status')).value).toBe('active');
      expect((await readNodeProp(warp, 'task:wesley', 'owner')).value).toBe('james');
    } finally {
      await warp.close();
    }
  });

  it('refuses Intent.createNode when the node already exists in the observed basis without publishing', async () => {
    const repo = await makeGitRepo('warp-1451-create-');
    const warp = await Warp.openLocal('tasks', { at: repo });
    try {
      const first = await warp.as('alice').execute(
        Intent.createNode('task:1', { title: 'Original' }),
      );
      expect(first).toBeInstanceOf(RetainedWriteReceipt);
      const refsBefore = listWarpRefs(repo);

      const duplicate = await warp.as('alice').execute(
        Intent.createNode('task:1', { title: 'Duplicate' }),
      );
      expect(duplicate).toBeInstanceOf(UnpublishedWriteReceipt);
      expect(duplicate.publicationStatus).toBe('unpublished');
      if (duplicate instanceof UnpublishedWriteReceipt) {
        expect(duplicate.cause).toBe('git-warp.write.node-already-exists');
      }
      expect(listWarpRefs(repo)).toEqual(refsBefore);
      expect((await readNodeProp(warp, 'task:1', 'title')).value).toBe('Original');
    } finally {
      await warp.close();
    }
  });

  it('distinguishes Intent.unset() deletion from explicit null and supports empty putNode/patchNode, link, unlink, removeNode, and atomic batches', async () => {
    const repo = await makeGitRepo('warp-1451-ops-');
    const warp = await Warp.openLocal('tasks', { at: repo });
    try {
      const batch = await warp.as('alice').execute([
        Intent.createNode('task:api', { title: 'Design API', assignee: 'alice', temp: 'drop' }),
        Intent.createNode('task:docs', { title: 'Write docs' }),
        Intent.link('task:docs', 'depends-on', 'task:api'),
      ]);
      expect(batch).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readEdgePresence(warp, 'task:docs', 'task:api', 'depends-on')).present).toBe(true);

      // patchNode with Intent.unset() vs null
      const patched = await warp.as('alice').execute(
        Intent.patchNode('task:api', { assignee: Intent.unset(), note: null }),
      );
      expect(patched).toBeInstanceOf(RetainedWriteReceipt);

      const assignee = await readNodeProp(warp, 'task:api', 'assignee');
      expect(assignee.present).toBe(false);
      const note = await readNodeProp(warp, 'task:api', 'note');
      expect(note.present).toBe(true);
      expect(note.value).toBeNull();

      // Empty patchNode standalone produces an explicit unpublished empty-patch outcome without touching Git,
      // succeeds in an atomic batch with other ops, and refuses on an absent node.
      const standaloneEmptyPatch = await warp.as('alice').execute(Intent.patchNode('task:api', {}));
      expect(standaloneEmptyPatch).toBeInstanceOf(UnpublishedWriteReceipt);
      expect(standaloneEmptyPatch.publicationStatus).toBe('unpublished');
      if (standaloneEmptyPatch instanceof UnpublishedWriteReceipt) {
        expect(standaloneEmptyPatch.cause).toBe('git-warp.write.empty-patch');
      }
      expect(await warp.as('alice').execute([
        Intent.patchNode('task:api', {}),
        Intent.patchNode('task:api', { status: 'verified' }),
      ])).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readNodeProp(warp, 'task:api', 'status')).value).toBe('verified');

      const absentPatch = await warp.as('alice').execute(Intent.patchNode('task:missing', { a: 1 }));
      expect(absentPatch).toBeInstanceOf(UnpublishedWriteReceipt);
      expect(absentPatch.publicationStatus).toBe('unpublished');

      // Empty putNode clears all observed keys while keeping the node alive
      expect(await warp.as('alice').execute(Intent.putNode('task:api', {}))).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readNodePresence(warp, 'task:api')).present).toBe(true);
      expect((await readNodeProp(warp, 'task:api', 'title')).present).toBe(false);
      expect((await readNodeProp(warp, 'task:api', 'note')).present).toBe(false);

      // unlink and removeNode
      expect(await warp.as('alice').execute(Intent.unlink('task:docs', 'depends-on', 'task:api'))).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readEdgePresence(warp, 'task:docs', 'task:api', 'depends-on')).present).toBe(false);

      expect(await warp.as('alice').execute(Intent.removeNode('task:docs'))).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readNodePresence(warp, 'task:docs')).present).toBe(false);
    } finally {
      await warp.close();
    }
  });

  it('publishes atomic [putNode, patchNode(unset)] batches across arbitrary key orderings (#1451, F-1)', async () => {
    const repo = await makeGitRepo('warp-1451-f1-');
    const warp = await Warp.openLocal('tasks', { at: repo });
    try {
      const zeroPutClear = await warp.as('alice').execute([
        Intent.putNode('task:a', { x: 1, z: 'initial' }),
        Intent.patchNode('task:a', { z: Intent.unset() }),
      ]);
      expect(zeroPutClear).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readNodeProp(warp, 'task:a', 'z')).present).toBe(false);

      expect(await warp.as('alice').execute(
        Intent.putNode('task:b', { a: 'temp', k: 'clear-by-put', x: 1 }),
      )).toBeInstanceOf(RetainedWriteReceipt);

      const putClearThenEarlierUnset = await warp.as('alice').execute([
        Intent.putNode('task:b', { a: 'temp', x: 2 }),
        Intent.patchNode('task:b', { a: Intent.unset() }),
      ]);
      expect(putClearThenEarlierUnset).toBeInstanceOf(RetainedWriteReceipt);
      expect((await readNodeProp(warp, 'task:b', 'k')).present).toBe(false);
      expect((await readNodeProp(warp, 'task:b', 'a')).present).toBe(false);
      expect((await readNodeProp(warp, 'task:b', 'x')).value).toBe(2);
    } finally {
      await warp.close();
    }
  });

  it('converges multi-writer putNode so observed omitted keys clear while concurrent unseen keys survive', async () => {
    const repoA = await makeGitRepo('warp-1451-conv-a-');
    const repoB = await makeGitRepo('warp-1451-conv-b-');

    // Writer A creates initial state in repoA
    const warpA1 = await Warp.openLocal('tasks', { at: repoA });
    try {
      const init = await warpA1.as('alice').execute(
        Intent.createNode('task:shared', { title: 'A', observed: 'drop-me' }),
      );
      expect(init).toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpA1.close();
    }

    // Sync Writer A's initial chain and substrate marker into repoB so Writer B observes { title: 'A', observed: 'drop-me' }
    execFileSync(
      'git',
      [
        'fetch',
        repoA,
        '+refs/warp/tasks/writers/*:refs/warp/tasks/writers/*',
        '+refs/warp/tasks/substrate-version:refs/warp/tasks/substrate-version',
      ],
      { cwd: repoB },
    );

    // Offline divergence:
    // - Writer A adds a new concurrent key `unseen: 'keep-me'` in repoA
    // - Writer B runs `Intent.putNode('task:shared', { title: 'B' })` in repoB
    const warpA2 = await Warp.openLocal('tasks', { at: repoA });
    try {
      const aWrite = await warpA2.as('alice').execute(
        Intent.patchNode('task:shared', { unseen: 'keep-me' }),
      );
      expect(aWrite).toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpA2.close();
    }

    const warpB = await Warp.openLocal('tasks', { at: repoB });
    try {
      const bWrite = await warpB.as('bob').execute(
        Intent.putNode('task:shared', { title: 'B' }),
      );
      expect(bWrite).toBeInstanceOf(RetainedWriteReceipt);
    } finally {
      await warpB.close();
    }

    // Converge both writer chains into repoB and verify final state
    execFileSync('git', ['fetch', repoA, '+refs/warp/tasks/writers/*:refs/warp/tasks/writers/*'], { cwd: repoB });

    const converged = await Warp.openLocal('tasks', { at: repoB });
    try {
      const title = await readNodeProp(converged, 'task:shared', 'title');
      const observed = await readNodeProp(converged, 'task:shared', 'observed');
      const unseen = await readNodeProp(converged, 'task:shared', 'unseen');

      expect(title.present).toBe(true);
      expect(title.value).toBe('B');
      expect(observed.present).toBe(false);
      expect(unseen.present).toBe(true);
      expect(unseen.value).toBe('keep-me');
    } finally {
      await converged.close();
    }
  });
});
