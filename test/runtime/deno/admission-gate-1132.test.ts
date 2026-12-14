import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { assert, assertEquals } from "./assertions.ts";
import { createTestRepo, denoRuntimeTest } from "./helpers.ts";
import { Dot } from "../../../src/domain/crdt/Dot.ts";
import { createFrontier } from "../../../src/domain/services/Frontier.ts";
import { createEmptyState, reducePatches } from "../../../src/domain/services/JoinReducer.ts";
import { applySyncResponse } from "../../../src/domain/services/sync/SyncProtocol.ts";
import Patch from "../../../src/domain/types/Patch.ts";
import NodeAdd from "../../../src/domain/types/ops/NodeAdd.ts";
import NodeRemove from "../../../src/domain/types/ops/NodeRemove.ts";
import V21MigrationSession from "../../../scripts/v20-to-v21/V21MigrationSession.ts";
import { readV19PreWorldlineManifest, restoreV19PreWorldlineFixture, withFixtureHost } from "../../helpers/V19PreWorldlineFixture.ts";

type RawForeignSyncResponse = {
  readonly type: "sync-response";
  readonly frontier: { readonly bob: string };
  readonly patches: readonly [{
    readonly writerId: string;
    readonly sha: string;
    readonly patch: {
      readonly schema: number;
      readonly writer: string;
      readonly lamport: number;
      readonly context: Record<string, number>;
      readonly ops: readonly [{ readonly type: "NodeAdd"; readonly node: string; readonly dot: { readonly writerId: string; readonly counter: number } }];
    };
  }];
};

const git = (cwd: string, args: readonly string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const errorCodeOf = (error: Error): string | null =>
  "code" in error && typeof Reflect.get(error, "code") === "string" ? String(Reflect.get(error, "code")) : null;

denoRuntimeTest("admission-gate-1132: refuses E_PATCH_FOREIGN_ADD_DOT and admits gapped counters + cross-writer removes", async () => {
  const repo = await createTestRepo("gate-1132");
  try {
    const alice = await repo.openGraph("admission", "alice");
    const foreign: RawForeignSyncResponse = {
      type: "sync-response",
      frontier: { bob: "a".repeat(40) },
      patches: [{
        writerId: "bob", sha: "a".repeat(40),
        patch: { schema: 2, writer: "bob", lamport: 1, context: {}, ops: [{ type: "NodeAdd", node: "forged", dot: { writerId: "alice", counter: 5 } }] },
      }],
    };
    let syncCode: string | null = null;
    try {
      // @ts-expect-error raw wire fixture for sync ingress verification
      applySyncResponse(foreign, createEmptyState(), createFrontier());
    } catch (error) { syncCode = error instanceof Error ? errorCodeOf(error) : null; }
    assertEquals(syncCode, "E_PATCH_FOREIGN_ADD_DOT");

    let syncWithCode: string | null = null;
    try { await alice.syncWith({ processSyncRequest: () => Promise.resolve(foreign) }); } catch (error) { syncWithCode = error instanceof Error ? errorCodeOf(error) : null; }
    assertEquals(syncWithCode, "E_PATCH_FOREIGN_ADD_DOT");

    const p1 = new Patch({ writer: "alice", lamport: 1, context: { alice: 19 }, ops: [new NodeAdd("gapped", new Dot("alice", 3)), new NodeAdd("kept", new Dot("alice", 19))] });
    const p2 = new Patch({ writer: "bob", lamport: 2, context: { alice: 19, bob: 7 }, ops: [new NodeRemove("gapped", ["alice:3"]), new NodeAdd("peer", new Dot("bob", 7))] });
    assertEquals([...reducePatches([{ patch: p1, sha: "b".repeat(40) }, { patch: p2, sha: "c".repeat(40) }]).nodeAlive.elements()].sort(), ["kept", "peer"]);
  } finally { await repo.cleanup(); }
});

denoRuntimeTest("admission-gate-1132: refuses unmigrated v19 fixture and preserves lane SHAs after migration", async () => {
  const repository = await restoreV19PreWorldlineFixture(await readV19PreWorldlineManifest());
  try {
    let refusalCode: string | null = null;
    try { await withFixtureHost(repository, "golden", "reader", async (host) => await host.materialize()); } catch (error) { refusalCode = error instanceof Error ? errorCodeOf(error) : null; }
    assertEquals(refusalCode, "E_SUBSTRATE_MIGRATION_REQUIRED");

    const beforeShas = new Map<string, string>();
    for (const line of git(repository, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/warp/golden/writers/"]).split("\n")) {
      const [ref, sha] = line.split(" ");
      if (ref !== undefined && sha !== undefined) { beforeShas.set(ref, sha); }
    }
    assert(beforeShas.size >= 2, "expected golden lane writer refs");
    const session = await V21MigrationSession.open(repository);
    try { assertEquals((await session.migrate("golden", new Map())).status, "migrated"); } finally { await session.close(); }
    for (const [ref, sha] of beforeShas) { assertEquals(git(repository, ["rev-parse", ref]), sha, `lane SHA mutated for ${ref}`); }

    await withFixtureHost(repository, "golden", "reader", async (host) => {
      const state = await host.materialize();
      assert(state.nodeAlive.contains("doc:readme"), "expected doc:readme visible");
      assertEquals((await host.getNodeProps("doc:readme"))?.["title"] ?? null, "Read me");
    });
  } finally { await rm(repository, { recursive: true, force: true }); }
});
