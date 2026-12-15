#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX']) {
  delete process.env[name];
}

const dist = (relPath) => import(pathToFileURL(resolve('dist', relPath)).href);
const [
  { default: GitStorage }, { getDefaultRuntimeHostNodePorts }, { resolveWarpStorage },
  { default: NodePropertyQuestion }, { default: NodeQuestion }, { default: ObserverIdentity },
  { default: Purpose }, { default: ReadBudget }, { default: WarpAccessDenied }, { default: WarpReadGrant },
  { Dot }, { default: ConeBasis }, { default: ConeBasisHead }, { default: ConeLaneBasis },
  { default: ConeReadExecutor }, { default: ObservedWriteFrontier }, { default: Patch }, { default: NodeAdd }, { default: NodePropSet },
  { default: NodeRemove }, { buildConeHeadRef }, { buildWriterRef },
  { CONE_TRIE_GEOMETRY, CONE_TRIE_LAYOUT }, { default: WarpAccessPort }, { default: V21MigrationSession },
] = await Promise.all([
  dist('src/application/GitStorage.js'), dist('src/application/RuntimeHostNodeDefaults.js'), dist('src/application/WarpStorageRegistry.js'),
  dist('src/domain/api/NodePropertyQuestion.js'), dist('src/domain/api/NodeQuestion.js'), dist('src/domain/api/ObserverIdentity.js'),
  dist('src/domain/api/Purpose.js'), dist('src/domain/api/ReadBudget.js'), dist('src/domain/api/WarpAccessDenied.js'), dist('src/domain/api/WarpReadGrant.js'),
  dist('src/domain/crdt/Dot.js'), dist('src/domain/services/cone/ConeBasis.js'), dist('src/domain/services/cone/ConeBasisHead.js'), dist('src/domain/services/cone/ConeLaneBasis.js'),
  dist('src/domain/services/read/ConeReadExecutor.js'), dist('src/domain/types/ObservedWriteFrontier.js'), dist('src/domain/types/Patch.js'), dist('src/domain/types/ops/NodeAdd.js'), dist('src/domain/types/ops/NodePropSet.js'),
  dist('src/domain/types/ops/NodeRemove.js'), dist('src/domain/utils/ConeRefLayout.js'), dist('src/domain/utils/RefLayout.js'),
  dist('src/infrastructure/adapters/GitConeBasisTreeEntries.js'), dist('src/ports/WarpAccessPort.js'), dist('scripts/v20-to-v21/V21MigrationSession.js'),
]);

const OBSERVER = ObserverIdentity.of('person', 'cross-platform-1132');
const PURPOSE = Purpose.of('acceptance', 'verify', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });
const ACCESS = new (class extends WarpAccessPort {
  authorizeRead() { return Promise.resolve(GRANT); }
  authorizeWrite() { return Promise.resolve(new WarpAccessDenied('read-only')); }
})();

const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const assertEq = (a, b, label) => { if (a !== b) { throw new Error(`VerifyCrossPlatformAdmission1132: ${label}: expected ${String(b)}, got ${String(a)}`); } };
async function assertRejectsCode(action, expected, label) {
  let code = null;
  try { await action(); } catch (err) { code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : null; }
  assertEq(code, expected, label);
}
async function restoreBundle(fixtureDir, prefix) {
  const manifest = JSON.parse(await readFile(join(fixtureDir, 'manifest.json'), 'utf8'));
  const bundle = join(fixtureDir, manifest.bundlePath);
  assertEq(createHash('sha256').update(await readFile(bundle)).digest('hex'), manifest.bundleSha256, `bundle sha256 ${fixtureDir}`);
  const dir = await mkdtemp(join(tmpdir(), prefix));
  git(dir, ['init', '-q', '--initial-branch=fixture']);
  git(dir, ['fetch', '-q', bundle, 'refs/warp/*:refs/warp/*']);
  return { dir, manifest };
}
async function drainRead(exec, question) {
  const obs = await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question });
  const answers = [];
  for await (const answer of obs) { answers.push(answer); }
  return { answers, receipt: await obs.receipt };
}
const cleanupDir = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const runtimeName = () => (typeof Reflect.get(globalThis, 'Deno') !== 'undefined' ? 'deno' : typeof Reflect.get(globalThis, 'Bun') !== 'undefined' ? 'bun' : 'node');

const checks = [];
const ports = getDefaultRuntimeHostNodePorts();

// 1, 2a & 3a: Unmigrated v19 refusal, V21Migration lane SHA preservation, cone reads, underdetermined causality.
const v19 = await restoreBundle(resolve('fixtures/v19/pre-worldline'), 'warp-xp-v19-');
try {
  const unmigrated = await GitStorage.open({ cwd: v19.dir });
  try {
    await assertRejectsCode(() => resolveWarpStorage(unmigrated).runtimeStorage.createConeDerivationServices({
      timelineName: 'golden', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random,
    }), 'E_SUBSTRATE_MIGRATION_REQUIRED', 'unmigrated v19 refusal');
  } finally { await unmigrated.close(); }
  checks.push('v19-unmigrated-refused');

  const beforeShas = new Map();
  for (const graph of ['golden', 'counter-reset']) {
    for (const rawLine of git(v19.dir, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${graph}/writers/`]).split(/\r?\n/u)) {
      const [ref, sha] = rawLine.trim().split(' ');
      if (ref && sha) { beforeShas.set(ref, sha); }
    }
  }
  assertEq(beforeShas.size > 0, true, 'expected non-empty v19 lane writer refs');
  const session = await V21MigrationSession.open(v19.dir);
  try {
    assertEq((await session.migrate('golden', new Map())).status, 'migrated', 'v19 golden migrate');
    assertEq((await session.migrate('counter-reset', new Map())).status, 'migrated', 'v19 counter-reset migrate');
  } finally { await session.close(); }
  for (const [ref, sha] of beforeShas) { assertEq(git(v19.dir, ['rev-parse', ref]), sha, `v19 SHA ${ref}`); }
  checks.push('v19-migrated-shas-preserved');

  const storage = await GitStorage.open({ cwd: v19.dir });
  try {
    const rt = resolveWarpStorage(storage).runtimeStorage;
    const svcs = await rt.createConeDerivationServices({ timelineName: 'golden', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
    const exec = new ConeReadExecutor({ graph: 'golden', access: ACCESS, cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: 'golden', store: svcs.store, feed: svcs.feed })) });
    const first = await drainRead(exec, new NodePropertyQuestion('doc:readme', 'title'));
    assertEq(first.receipt.status, 'completed', 'golden read status');
    assertEq(first.answers[0]?.value, 'Read me', 'golden title');
    assertEq(git(v19.dir, ['cat-file', 'blob', `${buildConeHeadRef('golden')}:layout`]), CONE_TRIE_LAYOUT.trim(), 'golden cone layout');
    const rtSvcs = await rt.createRuntimeStorageServices({ timelineName: 'golden', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec });
    try {
      await rtSvcs.patchJournal.appendPatch({
        patch: new Patch({
          writer: 'carol', lamport: 99, context: {},
          ops: [new NodePropSet('doc:readme', 'title', 'carol-edit')],
          observedFrontier: new ObservedWriteFrontier('golden', []),
        }),
        graph: 'golden', writer: 'carol', targetRef: buildWriterRef('golden', 'carol'), expectedHead: null, parent: null, attachments: [],
      });
    } finally { await rtSvcs.materializations.close(); }
    assertEq((await drainRead(exec, new NodePropertyQuestion('doc:readme', 'title'))).answers[0]?.plurality?.[0]?.causality, 'underdetermined', 'historical underdetermined causality');
  } finally { await storage.close(); }
  checks.push('v19-cone-read-underdetermined');
} finally { await cleanupDir(v19.dir); }

// 2b & 3b: v20/late-writes SHA preservation + cone read.
const v20 = await restoreBundle(resolve('fixtures/v20/late-writes'), 'warp-xp-v20-');
try {
  const session = await V21MigrationSession.open(v20.dir);
  try { assertEq((await session.migrate('late', new Map())).status, 'already-migrated', 'v20 late migrate'); } finally { await session.close(); }
  assertEq(git(v20.dir, ['rev-parse', buildWriterRef('late', 'alice')]), v20.manifest.outcome.lateLaneCommit, 'v20 alice SHA');
  const storage = await GitStorage.open({ cwd: v20.dir });
  try {
    const svcs = await resolveWarpStorage(storage).runtimeStorage.createConeDerivationServices({ timelineName: 'late', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
    const exec = new ConeReadExecutor({ graph: 'late', access: ACCESS, cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: 'late', store: svcs.store, feed: svcs.feed })) });
    const res = await drainRead(exec, new NodeQuestion('late:lane'));
    assertEq(res.receipt.status, 'completed', 'v20 late read');
    assertEq(res.answers[0]?.present, true, 'v20 late:lane visible');
  } finally { await storage.close(); }
  checks.push('v20-late-writes-verified');
} finally { await cleanupDir(v20.dir); }

// 3c & 4: Fresh v21 gapped counters + cross-writer remove, persisted foreign add-dot refusal, pre-epoch basis refusal.
const freshDir = await mkdtemp(join(tmpdir(), 'warp-xp-v21-'));
try {
  git(freshDir, ['init', '-q', '--initial-branch=main']);
  git(freshDir, ['config', 'user.email', 'xp@example.invalid']);
  git(freshDir, ['config', 'user.name', 'Cross Platform']);
  const storage = await GitStorage.open({ cwd: freshDir });
  try {
    const binding = resolveWarpStorage(storage);
    const rt = await binding.runtimeStorage.createRuntimeStorageServices({ timelineName: 'xp', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec });
    try {
      await rt.patchJournal.appendPatch({
        patch: new Patch({ writer: 'alice', lamport: 1, context: { alice: 19 }, ops: [new NodeAdd('gap', new Dot('alice', 3)), new NodeAdd('keep', new Dot('alice', 19))] }),
        graph: 'xp', writer: 'alice', targetRef: buildWriterRef('xp', 'alice'), expectedHead: null, parent: null, attachments: [],
      });
      await rt.patchJournal.appendPatch({
        patch: new Patch({ writer: 'bob', lamport: 2, context: { alice: 19, bob: 5 }, ops: [new NodeRemove('gap', ['alice:3']), new NodeAdd('peer', new Dot('bob', 5))] }),
        graph: 'xp', writer: 'bob', targetRef: buildWriterRef('xp', 'bob'), expectedHead: null, parent: null, attachments: [],
      });
      const svcs = await binding.runtimeStorage.createConeDerivationServices({ timelineName: 'xp', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
      const cone = ConeLaneBasis.ofLane({ lane: 'xp', store: svcs.store, feed: svcs.feed });
      const exec = new ConeReadExecutor({ graph: 'xp', access: ACCESS, cone: () => Promise.resolve(cone) });
      assertEq((await drainRead(exec, new NodeQuestion('gap'))).answers[0]?.present, false, 'cross-writer removed gap');
      assertEq((await drainRead(exec, new NodeQuestion('keep'))).answers[0]?.present, true, 'gapped add keep visible');

      const bobHead = await binding.history.readRef(buildWriterRef('xp', 'bob'));
      await rt.patchJournal.appendPatch({
        patch: { schema: 2, writer: 'bob', lamport: 3, context: { bob: 6 }, ops: [{ type: 'NodeAdd', node: 'forged', dot: { writerId: 'alice', counter: 1 } }] },
        graph: 'xp', writer: 'bob', targetRef: buildWriterRef('xp', 'bob'), expectedHead: bobHead, parent: bobHead, attachments: [],
      });
      await assertRejectsCode(() => cone.advance(), 'E_PATCH_FOREIGN_ADD_DOT', 'persisted foreign add-dot refusal');

      const head = ConeBasisHead.forLane('xp');
      const published = await svcs.store.publishBasis(head, ConeBasis.empty(), await svcs.store.readBasis(head));
      const frontierOid = (await binding.history.readTreeObjectEntries(published.revision)).find((e) => e.name === 'frontier')?.oid ?? '';
      const preEpoch = await binding.history.writeTree([`100644 blob ${frontierOid}\tfrontier`, `100644 blob ${await binding.history.writeBlob(CONE_TRIE_GEOMETRY)}\tlayout`]);
      await binding.history.updateRef(buildConeHeadRef('xp'), preEpoch);
      await assertRejectsCode(() => svcs.store.readBasis(head), 'E_DERIVED_BASIS_REBUILD_REQUIRED', 'pre-epoch basis refusal');
    } finally { await rt.materializations.close(); }
  } finally { await storage.close(); }
  checks.push('v21-gapped-foreign-preepoch');
} finally { await cleanupDir(freshDir); }

process.stdout.write(`${JSON.stringify({ platform: process.platform, runtime: runtimeName(), passed: checks })}\n`);
