// Phase 1 executable specification (target v21.0.0 policy boundary).
// Exercises Warp.open({ storage, graph, access }) using @git-stunts/git-warp/policy,
// observer/purpose enforcement, read and write denials, and 3-state reconciliation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { GitStorage, Intent, Warp, WarpObstructionError } from '@git-stunts/git-warp';
import {
  ObserverIdentity,
  Purpose,
  ReadBudget,
  WarpAccessDenied,
  WarpAccessPort,
  WarpReadGrant,
  WarpWriteGrant,
} from '@git-stunts/git-warp/policy';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

class TaskPolicy extends WarpAccessPort {
  authorizeWrite(request) {
    if (request.actor !== 'planner') {
      return Promise.resolve(new WarpAccessDenied('only planner may write tasks'));
    }
    return Promise.resolve(new WarpWriteGrant({
      authority: 'policy:planner',
      budget: { records: 64, bytes: 65_536, work: 1_000 },
    }));
  }

  authorizeRead(request) {
    if (request.subject === 'secret:token') {
      return Promise.resolve(new WarpAccessDenied('secret nodes are restricted'));
    }
    return Promise.resolve(new WarpReadGrant({
      authority: `policy:${request.observer.toString()}`,
      budget: request.budget ?? ReadBudget.of({ records: 32, bytes: 16_384, work: 256 }),
    }));
  }
}

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-07-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });

  const warp = await Warp.open({
    storage: GitStorage.at(repo),
    graph: 'tasks',
    access: new TaskPolicy(),
  });

  try {
    // Authorized writer commits normally.
    const admitted = await warp.as('planner').commit([
      Intent.putNode('task:public', { title: 'Public task' }),
      Intent.putNode('secret:token', { value: 'do-not-expose' }),
    ]);
    assert.equal(admitted.publicationStatus, 'published');

    // Unauthorized writer receives an explicit unpublished outcome (safe not to guess).
    const deniedWrite = await warp.as('guest').tryCommit(
      Intent.putNode('task:unauthorized', { title: 'Nope' }),
    );
    assert.equal(deniedWrite.status, 'unpublished');
    assert.equal(deniedWrite.publicationStatus, 'unpublished');

    // If an indeterminate outcome occurs, callers reconcile directly on the writer handle.
    if (deniedWrite.status === 'indeterminate') {
      const reconciled = await warp.as('guest').reconcile(deniedWrite);
      assert.ok(reconciled !== null);
    }

    // Observer reads permitted node and receives typed refusal (never null) for secret node.
    const view = warp.forObserver(ObserverIdentity.of('agent', 'summarizer'), {
      purpose: Purpose.of('tasks', 'summarize', 1),
      budget: ReadBudget.of({ records: 16, bytes: 8_192, work: 128 }),
    });

    const allowed = await view.node('task:public').read();
    assert.equal(allowed.ok, true);
    assert.equal(allowed.value?.props.title, 'Public task');

    const refused = await view.node('secret:token').read();
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 'refused');

    await assert.rejects(
      async () => await view.node('secret:token').get(),
      (err) => err instanceof WarpObstructionError && err.receipt.status === 'refused',
    );
  } finally {
    await warp.close();
  }

  console.log('07-access-control passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
