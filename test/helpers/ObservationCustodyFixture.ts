import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import type ObservationAttempt from '../../src/domain/services/custody/ObservationAttempt.ts';
import ObservationAttemptId from '../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCustodyRoots from '../../src/domain/services/custody/ObservationCustodyRoots.ts';
import ObservationCustodyService from '../../src/domain/services/custody/ObservationCustodyService.ts';
import ConeFrontier from '../../src/domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../src/domain/services/cone/ConeWriterPosition.ts';
import ObservationDependency from '../../src/domain/services/custody/ObservationDependency.ts';
import ObservationDependencyClaim from '../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../src/domain/services/custody/ObservationDigest.ts';
import ObservationEvidenceBinding from '../../src/domain/services/custody/ObservationEvidenceBinding.ts';
import ObservationIndeterminate from '../../src/domain/services/custody/ObservationIndeterminate.ts';
import ObservationPrepared from '../../src/domain/services/custody/ObservationPrepared.ts';
import ObservationQuestion from '../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationReceiptCore from '../../src/domain/services/custody/ObservationReceiptCore.ts';
import ObservationSupportLimits from '../../src/domain/services/custody/ObservationSupportLimits.ts';
import type { ObservationSupportSources } from '../../src/domain/services/custody/ObservationSupportRequest.ts';
import ObservationWritePremise from '../../src/domain/services/custody/ObservationWritePremise.ts';
import ConeFrontierCborCodec from '../../src/infrastructure/adapters/ConeFrontierCborCodec.ts';
import EntropyObservationAttemptSource from '../../src/infrastructure/adapters/EntropyObservationAttemptSource.ts';
import GitCasObservationCustodyAdapter from '../../src/infrastructure/adapters/GitCasObservationCustodyAdapter.ts';
import GitCasObservationSupportAdapter from '../../src/infrastructure/adapters/GitCasObservationSupportAdapter.ts';
import { WARP_APPLICATION_REF_PREFIXES } from '../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import SeededRandomPort from './SeededRandomPort.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import NodeCryptoAdapter from '../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';
import type ObservationAttemptSourcePort from '../../src/ports/ObservationAttemptSourcePort.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';
import type ObservationSupportPort from '../../src/ports/ObservationSupportPort.ts';

export const FIXTURE_GRAPH = 'custody-fixture';
export const FIXTURE_DIGEST = new ObservationDigest('ab'.repeat(32));
export const FIXTURE_ATTEMPT = new ObservationAttemptId('f'.repeat(32));
export const DEFAULT_SUPPORT_LIMITS = new ObservationSupportLimits({
  dependencies: 4096, frontierBytes: 1024 * 1024, work: 100_000,
});

/** One opened store and the production services over it. */
export type OpenedCustody = {
  readonly store: ContentAddressableStore;
  readonly custody: GitCasObservationCustodyAdapter;
  readonly support: GitCasObservationSupportAdapter;
  readonly service: ObservationCustodyService;
  /** Carrier publications made through this opening, for boundedness witnesses. */
  readonly carriersPublished: () => number;
};

/** The value as `type`, failing the test with a useful cause otherwise. */
export function narrowed<T extends object>(value: object | null, type: abstract new (...args: never[]) => T): T {
  if (value instanceof ObservationIndeterminate) {
    throw value.cause;
  }
  if (!(value instanceof type)) {
    throw new Error(`Expected ${type.name}, got ${JSON.stringify(value)} (${value?.constructor.name ?? 'null'})`);
  }
  return value;
}

export function git(path: string, args: readonly string[], input?: string): string {
  return execFileSync('git', [...args], { cwd: path, encoding: 'utf8', input }).trim();
}

/** Disposable bare repositories and stores, removed by {@link dispose}. */
export default class ObservationCustodyFixture {
  readonly #directories: string[] = [];
  readonly #stores = new Set<ContentAddressableStore>();

  async repository(format: string): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), 'warp-observation-custody-'));
    this.#directories.push(path);
    git(path, ['init', '--bare', '--quiet', `--object-format=${format}`]);
    git(path, ['config', 'user.name', 'Custody fixture']);
    git(path, ['config', 'user.email', 'custody@example.invalid']);
    git(path, ['config', 'gc.auto', '0']);
    return path;
  }

  /** Opens production services; `wrap` and `wrapSupport` may interpose on the custody and support ports, and `attempts` may fix the attempt ids. */
  async open(path: string, options: {
    readonly limit: number;
    readonly limits?: ObservationSupportLimits;
    readonly wrap?: (custody: ObservationCustodyPort) => ObservationCustodyPort;
    readonly wrapSupport?: (support: ObservationSupportPort) => ObservationSupportPort;
    readonly attempts?: ObservationAttemptSourcePort;
  }): Promise<OpenedCustody> {
    const plumbing = await Plumbing.createDefault({ cwd: path });
    const store = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: [...WARP_APPLICATION_REF_PREFIXES] });
    this.#stores.add(store);
    const crypto = new NodeCryptoAdapter();
    const custody = await GitCasObservationCustodyAdapter.open({
      reservations: store.reservations, graphName: FIXTURE_GRAPH, limit: options.limit, crypto,
    });
    if (!(custody instanceof GitCasObservationCustodyAdapter)) {
      throw new Error('Fixture custody did not open');
    }
    let carriers = 0;
    const support = new GitCasObservationSupportAdapter({
      publications: {
        commit: async (request) => {
          const published = await store.publications.commit(request);
          carriers += 1;
          return published;
        },
      },
      assets: store.assets,
      history: new GitTimelineHistoryAdapter({ plumbing }),
      crypto,
      random: new SeededRandomPort(),
      codec,
      graphName: FIXTURE_GRAPH,
      limits: options.limits ?? DEFAULT_SUPPORT_LIMITS,
    });
    const service = new ObservationCustodyService({
      custody: options.wrap === undefined ? custody : options.wrap(custody),
      support: options.wrapSupport === undefined ? support : options.wrapSupport(support),
      codec: new ObservationCustodyCborCodec(codec),
      crypto,
      attempts: options.attempts ?? new EntropyObservationAttemptSource(),
    });
    return { store, custody, support, service, carriersPublished: () => carriers };
  }

  async close(opened: OpenedCustody): Promise<void> {
    await opened.store.close();
    this.#stores.delete(opened.store);
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.#stores].map(async (store) => await store.close()));
    this.#stores.clear();
    await Promise.all(this.#directories.splice(0).map(async (path) => await rm(path, { recursive: true })));
  }
}

/** What `prepare` returns, for tests whose subject is what the ledger does with an arm. */
export function preparationOf(attempt: ObservationAttempt): ObservationPrepared {
  return new ObservationPrepared(attempt, new ObservationCustodyRoots([], []));
}

/** Fails every update of the namespace ledger: custody pins land, the ledger cannot advance. */
export async function freezeLedger(path: string): Promise<void> {
  const namespace = await GitCasObservationCustodyAdapter.namespaceOf(new NodeCryptoAdapter(), FIXTURE_GRAPH);
  const hook = join(path, 'hooks', 'reference-transaction');
  await writeFile(hook, [
    '#!/bin/sh',
    '[ "$1" = prepared ] || exit 0',
    `if grep -q ' refs/cas/reservations/${namespace}$'; then exit 1; fi`,
    'exit 0',
    '',
  ].join('\n'));
  await chmod(hook, 0o755);
}

export async function thawLedger(path: string): Promise<void> {
  await rm(join(path, 'hooks', 'reference-transaction'));
}

let writerSequence = 0;

/** Git's default: fast-import keeps fewer objects than this loose, so a test can remove one. */
const FAST_IMPORT_UNPACK_LIMIT = 100;
const FIXTURE_COMMITTER = 'committer Writer fixture <writer@example.invalid> 0 +0000';

/**
 * Writes `count` independent commits, each with an ancestor, under fixture refs
 * and returns their ids. Labels are unique, so no two commits are one object.
 * One `git fast-import` writes them all (#1341): each ref gets a root commit
 * with the empty tree, then its writer commit on top. The unpack limit is
 * Git's default whatever the host configures, so up to 49 writers stay loose.
 */
export function writerCommits(path: string, count: number): string[] {
  emptyTree(path);
  const commands: string[] = [];
  const marks: string[] = [];
  for (let index = 0; index < count; index++) {
    writerSequence += 1;
    const ref = `refs/warp/${FIXTURE_GRAPH}/writers/w${writerSequence}`;
    commands.push(
      `commit ${ref}\nmark :${2 * index + 1}\n${FIXTURE_COMMITTER}\ndata <<END\nancestor ${writerSequence}\nEND\n\n`,
      `commit ${ref}\nmark :${2 * index + 2}\n${FIXTURE_COMMITTER}\ndata <<END\nwriter ${writerSequence}\nEND\nfrom :${2 * index + 1}\n\n`,
    );
    marks.push(`get-mark :${2 * index + 2}\n`);
  }
  const script = `${commands.join('')}${marks.join('')}done\n`;
  const output = execFileSync('git', ['-c', `fastimport.unpackLimit=${String(FAST_IMPORT_UNPACK_LIMIT)}`, 'fast-import', '--quiet', '--done'], {
    cwd: path, encoding: 'utf8', input: script, maxBuffer: 64 * 1024 * 1024,
  }).trim();
  return output === '' ? [] : output.split('\n');
}

/** A cone basis tree with a real frontier naming `heads`, a layout blob and a label of its own. */
export function basisTree(path: string, label: string, heads: readonly string[] = []): string {
  const positions = heads.map((head, index): [string, ConeWriterPosition] => [`w${String(index).padStart(6, '0')}`, new ConeWriterPosition(head, 1)]);
  const encoded = new ConeFrontierCborCodec(codec).encode(new ConeFrontier(new Map(positions)));
  const frontier = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, encoding: 'utf8', input: encoded }).trim();
  const layout = blob(path, `layout ${label}`);
  return git(path, ['mktree'], `100644 blob ${frontier}\tfrontier\n100644 blob ${layout}\tlayout\n`);
}

export function blob(path: string, content: string): string {
  return git(path, ['hash-object', '-w', '--stdin'], content);
}

export function emptyTree(path: string): string {
  return git(path, ['mktree'], '');
}

export function readBindings(basis: string, dependencies: ObservationDependencyClaim = ObservationDependencyClaim.NONE): ObservationBindings {
  return bindings(basis, { dependencies, writePremise: null });
}

export function writeBindings(basis: string, predecessor: string | null = null): ObservationBindings {
  const writePremise = new ObservationWritePremise({ intents: FIXTURE_DIGEST, writerId: 'writer-1', predecessor });
  return bindings(basis, { dependencies: ObservationDependencyClaim.NONE, writePremise });
}

function bindings(
  basis: string,
  plan: { readonly dependencies: ObservationDependencyClaim; readonly writePremise: ObservationWritePremise | null },
): ObservationBindings {
  return new ObservationBindings({
    basis,
    observer: 'people/alice',
    question: new ObservationQuestion('node-property', 1),
    purpose: 'todo/display',
    budget: new ObservationBudget({ records: 10, bytes: 1024, work: 100 }),
    evidence: [new ObservationEvidenceBinding('authority', FIXTURE_DIGEST)],
    dependencies: plan.dependencies,
    writePremise: plan.writePremise,
  });
}

/** The claim a producer binds for `dependencies`, before building support. */
export async function claimOf(dependencies: readonly ObservationDependency[]): Promise<ObservationDependencyClaim> {
  return await ObservationDependencyClaim.of(new NodeCryptoAdapter(), dependencies);
}

export function readCore(label: string): ObservationReceiptCore {
  return new ObservationReceiptCore({
    family: 'observation', variant: 'completed', outcome: new TextEncoder().encode(`outcome ${label}`),
  });
}

export function writeCore(label: string): ObservationReceiptCore {
  return new ObservationReceiptCore({
    family: 'write', variant: 'retained', outcome: new TextEncoder().encode(`write ${label}`),
  });
}

export function sources(dependencies: readonly ObservationDependency[] = []): ObservationSupportSources {
  return { dependencies: stream(dependencies) };
}

export async function* stream<T>(values: readonly T[]): AsyncGenerator<T> {
  yield* values;
}

export function collectGarbage(path: string): void {
  git(path, ['reflog', 'expire', '--expire=now', '--all']);
  git(path, ['gc', '--prune=now', '--quiet']);
}

export function removeFixtureRefs(path: string): void {
  const refs = git(path, ['for-each-ref', '--format=%(refname)', `refs/warp/${FIXTURE_GRAPH}/writers/`]);
  for (const ref of refs.split('\n').filter((name) => name.length > 0)) {
    git(path, ['update-ref', '-d', ref]);
  }
}

export function treeDependency(oid: string): ObservationDependency {
  return new ObservationDependency('tree', oid);
}

export function blobDependency(oid: string): ObservationDependency {
  return new ObservationDependency('blob', oid);
}
