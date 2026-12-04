#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/DockerTimings.sh
source "$ROOT/scripts/DockerTimings.sh"
source_history=$1
update_ratchet=$2
entry_count=$3
shift 3
[[ "$source_history" == 0 || "$source_history" == 1 ]]
[[ "$update_ratchet" == 0 || "$update_ratchet" == 1 ]]
[[ "$entry_count" =~ ^[0-9]+$ && "$entry_count" -ge 1 ]]
entries=()
for ((index=0; index<entry_count; index++)); do entries+=("$1"); shift; done
[[ "$1" == -- ]]
shift
[[ "$#" -gt 0 ]]

project="git-warp-test-$$"
container="$project-run"
compose=(docker compose --project-name "$project" --file "$ROOT/docker/docker-compose.yml")
# The CI workflow sets this after configuring Buildx and the Actions cache runtime (see the
# override file); that route builds the whole test image through Compose. Every other run,
# including the release workflows, reuses the shared dependency image
# (scripts/DockerDepsImage.sh) and copies this checkout into a per-job container.
if [[ "${GIT_WARP_DOCKER_GHA_CACHE:-0}" == 1 ]]; then
  compose+=(--file "$ROOT/docker/docker-compose.gha-cache.yml")
  local_image=0
else
  local_image=1
fi
scratch=$(mktemp -d)
created=0
launching=0
orchestration_started=0
exec_pid=''
validate_path() {
  local path=$1 tracked
  case "/$path/" in
    *'/../'*|*'/./'*|*/.[gG][iI][tT]/*|*/[nN][oO][dD][eE]_[mM][oO][dD][uU][lL][eE][sS]/*|*'//'*) return 1;;
  esac
  [[ -n "$path" && "$path" != . && "$path" != vitest.config.ts ]] || return 1
  tracked=$(git -C "$ROOT" ls-files -- ":(icase,literal)$path") || return 1
  [[ -z "$tracked" ]] || return 1
  while [[ "$path" != . ]]; do
    [[ ! -L "$ROOT/$path" ]] || return 1
    path=$(dirname "$path")
  done
}

# shellcheck disable=SC2329 # cleanup (the EXIT trap) runs export_entry.
export_entry() {
  local entry=$1 path=${1#*:} target="$scratch/export" links
  rm -rf "$target"
  mkdir -p "$target"
  docker cp "$container:/app/$path" "$target/payload" || return 1
  links=$(find "$target" -type l -print) || return 1
  [[ -z "$links" ]] || {
    echo 'Refusing symlink in Docker artifacts' >&2; return 1;
  }
  validate_path "$path" || return 1
  if [[ "$entry" == directory:* ]]; then
    [[ -d "$target/payload" ]] || return 1
    if [[ -d "$ROOT/$path" ]]; then
      links=$(find "$ROOT/$path" -type l -print) || return 1
      [[ -z "$links" ]] || { echo 'Refusing symlink in artifact destination' >&2; return 1; }
    fi
    mkdir -p "$ROOT/$path"
    cp -R "$target/payload/." "$ROOT/$path/"
  else
    [[ -f "$target/payload" && ! -d "$ROOT/$path" ]] || return 1
    mkdir -p "$(dirname "$ROOT/$path")"
    cp "$target/payload" "$ROOT/$path"
  fi
}
# shellcheck disable=SC2329 # The EXIT trap below runs cleanup.
cleanup() {
  status=$?
  trap - EXIT
  trap '' INT TERM
  if [[ -n "$exec_pid" ]]; then
    kill "$exec_pid" 2>/dev/null || true
    wait "$exec_pid" 2>/dev/null || true
  fi
  if [[ "$created" != 1 && "$launching" == 1 ]]; then
    # docker run can create the container and then fail to start it, or be interrupted after
    # creating it. Remove it if it exists; a missing container is not an error here.
    docker stop --time 10 "$container" >/dev/null 2>&1 || true
    docker rm "$container" >/dev/null 2>&1 || true
  fi
  if [[ "$created" == 1 ]]; then
    timing_start
    docker stop --time 10 "$container" >/dev/null || {
      echo 'Failed to stop Docker test container' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    }
    timing_end docker-stop
    timing_start
    for entry in "${entries[@]}"; do
      [[ "$entry" == none ]] && continue
      [[ "$entry" == input:* ]] && continue
      export_entry "$entry" || {
        echo "Failed to export requested Docker artifact: ${entry#*:}" >&2
        if [[ "$status" == 0 ]]; then status=1; fi
      }
    done
    if [[ "$update_ratchet" == 1 ]]; then
      candidate="$scratch/vitest.config.ts"
      if docker cp "$container:/app/vitest.config.ts" "$candidate" && [[ "$status" == 0 ]] && \
        [[ ! -L "$candidate" && ! -L "$ROOT/vitest.config.ts" ]] && \
        cmp -s "$scratch/config-baseline.ts" "$ROOT/vitest.config.ts"; then
        cp "$candidate" "$ROOT/vitest.config.ts"
      else
        evidence="$ROOT/.ratchet/docker-results/$container"
        if validate_path ".ratchet/docker-results/$container"; then
          mkdir -p "$evidence"
          if [[ -f "$candidate" && ! -L "$candidate" && ! -L "$evidence/vitest.config.ts" ]]; then
            cp "$candidate" "$evidence/"
          fi
        fi
        echo "Coverage configuration was not applied; candidate retained in .ratchet/docker-results/$container" >&2
        if [[ "$status" == 0 ]]; then status=1; fi
      fi
    fi
    timing_end export
    timing_start
    docker rm "$container" >/dev/null || {
      echo 'Failed to remove Docker test container' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    }
    timing_end docker-rm
  fi
  if [[ "$orchestration_started" == 1 ]]; then
    "${compose[@]}" down --timeout 10 --rmi local || {
      echo 'Failed to clean up Docker test project' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    }
  fi
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for entry in "${entries[@]}"; do
  [[ "$entry" == none ]] && continue
  case "$entry" in directory:*|file:*|input:*) ;; *) echo "Invalid Docker artifact kind" >&2; exit 1;; esac
  validate_path "${entry#*:}" || { echo 'Invalid or tracked Docker artifact destination' >&2; exit 1; }
  if [[ "$entry" == input:* ]]; then [[ -f "$ROOT/${entry#*:}" ]]; fi
done
if [[ "$update_ratchet" == 1 ]]; then
  [[ ! -L "$ROOT/vitest.config.ts" ]]
  cp "$ROOT/vitest.config.ts" "$scratch/config-baseline.ts"
fi

# The build context holds only Git-tracked paths (their working-tree content), so ignored
# and untracked local files never enter the image, whatever .dockerignore or a local exclude says.
# COPYFILE_DISABLE=1 keeps macOS bsdtar from archiving each file's extended attributes and
# ACLs as AppleDouble entries: that host metadata is not project content, and reading it
# was most of the staging time. Other tars ignore the variable.
context="$scratch/context"
mkdir "$context"
timing_start
git -C "$ROOT" ls-files -z --cached > "$scratch/tracked-paths"
while IFS= read -r -d '' path; do
  parent=$path
  while [[ "$parent" == */* ]]; do
    parent=${parent%/*}
    if [[ -L "$ROOT/$parent" ]]; then
      echo 'Refusing symlink ancestor in Docker context' >&2
      exit 1
    fi
  done
  if [[ -e "$ROOT/$path" || -L "$ROOT/$path" ]]; then printf '%s\0' "$path"; fi
done < "$scratch/tracked-paths" | COPYFILE_DISABLE=1 tar -C "$ROOT" --null --no-recursion -T - -cf - | tar -C "$context" -xf -
export GIT_WARP_DOCKER_CONTEXT="$context"
timing_end stage-context

if [[ "$local_image" == 1 ]]; then
  timing_start
  deps_image=$(bash "$ROOT/scripts/DockerDepsImage.sh")
  timing_end deps-image
  # The job container is the only place this checkout's source lives; cleanup removes it
  # and keeps the shared image for the next job.
  timing_start
  launching=1
  docker run --detach --init --name "$container" "$deps_image" sleep infinity >/dev/null
  created=1
  timing_end docker-run
  timing_start
  docker cp "$context/." "$container:/app/"
  timing_end docker-cp
  # Preparation reports its own phases when timing is on.
  prepare_env=()
  if [[ "${GIT_WARP_DOCKER_TIMINGS:-}" == 1 ]]; then prepare_env=(--env GIT_WARP_DOCKER_TIMINGS=1); fi
  timing_start
  # The build log (tsc reports compile errors on stdout) goes to stderr, so a failed
  # preparation shows its cause and the run's stdout stays the test command's own.
  docker exec ${prepare_env[@]+"${prepare_env[@]}"} "$container" bash scripts/PrepareDockerWorkspace.sh >&2
  timing_end prepare
else
  orchestration_started=1
  "${compose[@]}" run --build --detach --no-deps --name "$container" test sleep infinity >/dev/null
  created=1
fi
if [[ "$source_history" == 1 ]]; then
  timing_start
  # Copy source refs only; graph-data refs and host Git configuration never enter the image.
  git -C "$ROOT" bundle create "$scratch/source.bundle" --branches --remotes --tags HEAD
  git clone --quiet --bare "$scratch/source.bundle" "$scratch/source.git"
  git --git-dir="$scratch/source.git" config --unset-all remote.origin.url
  git --git-dir="$scratch/source.git" config core.bare false
  git --git-dir="$scratch/source.git" config user.name 'Docker validation'
  git --git-dir="$scratch/source.git" config user.email docker@example.invalid
  if [[ -n "$(git -C "$ROOT" for-each-ref --format='%(refname)' refs/remotes/)" ]]; then
    git --git-dir="$scratch/source.git" fetch --quiet "$scratch/source.bundle" 'refs/remotes/*:refs/remotes/*'
  fi
  if [[ -n "$(git -C "$ROOT" for-each-ref --format='%(refname)' refs/tags/)" ]]; then
    git --git-dir="$scratch/source.git" fetch --quiet "$scratch/source.bundle" 'refs/tags/*:refs/tags/*'
  fi
  branch_ref=$(git -C "$ROOT" symbolic-ref --quiet HEAD || true)
  if [[ -n "$branch_ref" ]]; then
    git --git-dir="$scratch/source.git" symbolic-ref HEAD "$branch_ref"
  else
    git -C "$ROOT" rev-parse HEAD > "$scratch/source.git/HEAD"
  fi
  docker cp "$scratch/source.git/." "$container:/app/.git/"
  timing_end source-history
fi
for entry in "${entries[@]}"; do
  [[ "$entry" == input:* ]] || continue
  path=${entry#*:}
  validate_path "$path" || exit 1
  docker exec "$container" mkdir -p "/app/$(dirname "$path")"
  docker cp "$ROOT/$path" "$container:/app/$path"
done
exec_status=0
timing_start
docker exec --interactive "$container" bash scripts/run-in-docker.sh "$@" <&0 &
exec_pid=$!
wait "$exec_pid" || exec_status=$?
timing_end test-command
exit "$exec_status"
