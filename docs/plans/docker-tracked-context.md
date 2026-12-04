# Docker Test Images From Tracked Files Only

Status: implemented; release and merge state live in the linked issue and PR.

Version boundary: none. Developer tooling only; no package, API or storage change.

Decision owner: git-warp maintainers

Parent tracker: [GitHub Issue #1047](https://github.com/git-stunts/git-warp/issues/1047)

## Problem

Every test and benchmark runs in a COPY-based Docker container.
Before this change, `scripts/run-in-docker.sh` handed off to
`scripts/RunDockerTestContainer.sh`, which ran `docker compose run --build` on
the `test` service in `docker/docker-compose.yml` with `context: ..`.
`docker/Dockerfile.node22-slim` copies source with `COPY . .`.

The image received **the whole working directory**, filtered only by
`.dockerignore`. Git's view of the checkout played no part:

| Host file | In Git's view | In the test image before this change |
| --- | --- | --- |
| Tracked file, edited but unstaged | the change under test | yes |
| New file, staged | the change under test | yes |
| Untracked file (scratch, probe, tool output) | not part of the change | **yes** |
| Ignored by `.gitignore` only | not part of the change | **yes**, unless also in `.dockerignore` |
| Ignored by `.git/info/exclude` or a global exclude | not part of the change | **yes** |

Inside the container the Dockerfile runs `git init` and `git add -A`, so these
stray files also become *tracked* in the container's repository. Gates that
check the tracked or unignored inventory then judge files that are not part
of the change.

Incident: pushing #1046, the pre-push unit gate failed in
`test/unit/scripts/machine-local-path-policy.test.ts`. The offender was
`.graft/logs/mcp-runtime.ndjson`, a local tool log containing absolute host
paths. It was hidden on the host only by `.git/info/exclude`, so `git status`
was clean, but the build context included it.

The same gap makes container runs non-reproducible. An untracked fixture, a
leftover generated file or a half-written module can make a run pass or fail
where CI's fresh checkout would not. `.dockerignore` can't close this: it is
a deny-list, and it can't know about files each developer's tools create.

## Decision

The runner stages a build context from **existing paths `git ls-files`
lists**, taking each path's working-tree content. Docker then applies the
tracked `.dockerignore` to that context and performs the Dockerfile's build.

1. Before `docker compose run --build`, `RunDockerTestContainer.sh` creates a
   context directory inside its existing per-run scratch directory. It is
   removed by the existing cleanup trap.
2. It lists the index with `git ls-files -z --cached`: tracked files plus
   staged new files. A failed inventory stops the run before Docker starts,
   even if Git emitted partial output. It rejects symlink ancestors, which
   could redirect an indexed filename outside the checkout. It skips any
   listed path that no longer exists in the
   working tree, which is a deletion under test. It copies the rest with
   `tar --null --no-recursion -T -`, which keeps modes and symlinks and never
   pulls in a whole directory.
3. It exports `GIT_WARP_DOCKER_CONTEXT` with that directory. The `test`
   service reads `context: ${GIT_WARP_DOCKER_CONTEXT:-..}`, so a direct
   `docker compose` invocation without the runner still builds as before.
4. `.dockerignore` still applies inside the context, since it is itself
   tracked. It gains `.graft` to protect builds that bypass the runner.

The rule a developer has to know is the one Git already teaches: **a new file
must be `git add`ed to be tested.** Edits to tracked files do not need to be
staged.

This copies the working tree; it is not an atomic snapshot against concurrent
edits. Keep the checkout stable while the runner creates its context.

### What does not change

- `input:` entries (`--import-file`) still copy a named host file, including an
  ignored one, after the container starts. That is the explicit way to bring
  in an untracked input.
- `--source-history` still copies source refs through a bundle. Graph refs and
  host Git configuration stay out.
- Exports, the coverage ratchet, the container lifecycle and cleanup are
  unchanged.
- No host repository or Git directory is mounted.

### Shared dependency image (local runs)

A later change keeps the tracked-files context, but stops building an image
for each local run:

1. `docker/Dockerfile.node22-slim` has a `deps` stage. It holds the system
   packages, ShellCheck, shfmt and both `npm ci` installs. It copies only the
   package manifests, `patches/`, and the two scripts that the `prepare`
   script runs. It holds no project source. The `test` stage adds
   `COPY . .` and runs `scripts/PrepareDockerWorkspace.sh`.
2. `scripts/DockerDepsImage.sh` tags the `deps` stage
   `git-warp-deps:<hash>`. It first copies the files that the stage copies
   into a private build context. The hash covers exactly those copies, and a
   build reads the same copies, so a file that changes in the worktree later
   (for example while the run waits for the lock) cannot enter an image under
   that tag. If the image is absent, the script takes a host lock (a `mkdir`
   lock with an owner PID), checks for the image again, and builds
   `--target deps` from that context. Other runs wait for the lock. A lock
   whose owner process has ended is taken over. The script never deletes the
   image.
3. `scripts/RunDockerTestContainer.sh` starts `git-warp-test-<pid>-run` from
   that image, copies the tracked-files context into `/app`, and runs
   `scripts/PrepareDockerWorkspace.sh` there. That script builds `dist/`,
   creates the container Git repository, and runs
   `scripts/CheckHermeticWorkspace.sh`. Its output, including compile errors,
   goes to the run's stderr. The run then continues as before. The cleanup
   trap stops and removes the container, so no project source survives the
   run.

The CI workflow's Actions cache route (`GIT_WARP_DOCKER_GHA_CACHE=1`) and the
memory witnesses still build the full `test` stage through Compose or
`docker build`. The release workflows do not set that variable, so they take
the shared-image route. On a fresh runner that builds `deps` once.

`patches/` enters the hash and the image from the index, like the test
context. An untracked patch is not used until it is staged.

| Variable | Default | Meaning |
| --- | --- | --- |
| `GIT_WARP_DEPS_LOCK_DIR` | `/tmp` | Directory of the build lock `git-warp-deps-<hash>.lock` |
| `GIT_WARP_DEPS_LOCK_WAIT` | `1800` | Seconds a run waits for another run's build before it fails |
| `GIT_WARP_DOCKER_TIMINGS` | unset | `1` prints one `[docker-timing] <phase> <seconds>s` line on stderr per phase |

_Table 1. Shared dependency image settings._

A lock is stale when its owner process has ended, or when it has had no owner
file for more than one minute. To take over a stale lock, a run first creates
the takeover guard `git-warp-deps-<hash>.lock.takeover` (also a `mkdir`
lock). Holding the guard, it reads the owner again and removes the lock only if
the lock is still stale; then it removes the guard. While the guard is held,
nobody else can remove or replace the lock, so a live lock is never removed.
If the guard is held, or the lock cannot be removed, the run keeps waiting
until the bound, then fails with
`Timed out after <n>s waiting for the dependency image lock <path>`. The
message also names the guard if it exists. A run gives the guard back on every
exit except `SIGKILL`. To recover by hand, confirm that no
`DockerDepsImage.sh` process is running, then remove the lock directory and
its `.takeover` directory. A reused PID can make a dead owner look alive; such
a lock also ends in the bounded timeout (a known limit, deferred).

With `GIT_WARP_DOCKER_TIMINGS=1` the runner times `stage-context`,
`deps-image`, `docker-run`, `docker-cp`, `prepare`, `source-history`,
`test-command`, `docker-stop`, `export` and `docker-rm`, and the preparation
times `prepare-chmod`, `prepare-build`, `prepare-git-seed` and
`prepare-hermetic-check` in the container. The timing is plain bash
(`EPOCHREALTIME`, or whole seconds from `SECONDS` in an older bash). On macOS
the context is staged with `COPYFILE_DISABLE=1`, so `bsdtar` does not archive
extended attributes and ACLs; that host metadata is not project content.

Each change to a `deps` input adds an image of about 3 GB. The runner never
deletes one. List them with `docker image ls git-warp-deps` and remove old
tags with `docker image rm git-warp-deps:<tag>`.

## Alternatives considered

- **Add each offender to `.dockerignore`.** It fixes the reported file and
  nothing else, because every developer's tools create different files. The
  `.graft` line is kept only as defence for compose builds outside the runner.
- **Build from a commit (`git archive HEAD`).** This would also drop uncommitted
  edits to tracked files, forcing a commit before every test run. That is a
  bigger workflow change than this problem needs.
- **Generate `.dockerignore` from `git ls-files`.** A large, churning generated
  file in the tree, and still racy against files created after generation.

## Exclusions

- The direct `docker compose -f docker/docker-compose.test.yml` routes (node22,
  bun, deno) and the `benchmark` service don't go through the runner and keep
  `context: ..`. They can adopt the same context in a follow-up.
- No change to what tests may assume about the container's own Git repository.

## Acceptance

- Before Docker starts, the context contains only existing indexed paths.
  - An untracked file and a file excluded only by `.git/info/exclude` are absent.
  - An unstaged edit to a tracked file and a staged new file are present.
  - A partial failed inventory or a symlink ancestor prevents Docker startup.
  - Indexed leaf symlinks remain symlinks; copying does not dereference them.
- Selected source files survive into the image subject to `.dockerignore`.
  The final `/app` inventory also includes installed dependencies and generated
  build output, so its file count is not required to equal the host index count.
- A regression test in `test/unit/scripts/docker-artifact-export.test.ts`
  proves the same against a fixture repository with a fake `docker`. It
  covers untracked, locally excluded, edited, staged-new and
  deleted-but-tracked paths.
- The pre-push gate suite passes.
