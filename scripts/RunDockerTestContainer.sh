#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
installed_dependencies=0
remove_container=1
if [[ "${1:-}" == --installed-dependencies ]]; then
  installed_dependencies=1
  shift
  # GitHub removes a hosted runner with its job.
  if [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]; then remove_container=0; fi
fi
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
scratch=$(mktemp -d)
created=0
preparation="$project-prepare"
preparation_pid=''
orchestration_started=0
deps_lock=''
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
cleanup() {
  status=$?
  command_status=$status
  trap - EXIT
  trap '' INT TERM
  if [[ -n "$exec_pid" ]]; then
    kill "$exec_pid" 2>/dev/null || true
    wait "$exec_pid" 2>/dev/null || true
  fi
  if [[ -n "$preparation_pid" ]]; then
    kill "$preparation_pid" 2>/dev/null || true
    wait "$preparation_pid" 2>/dev/null || true
    docker rm --force "$preparation" >/dev/null 2>&1 || true
  fi
  if [[ -n "$deps_lock" ]]; then
    rm -rf "$deps_lock" 2>/dev/null || true
    deps_lock=''
  fi
  if [[ "$created" == 1 ]]; then
    if [[ "$remove_container" == 1 ]] && ! docker stop --time 10 "$container" >/dev/null; then
      echo 'Failed to stop Docker test container' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    fi
    for entry in "${entries[@]}"; do
      # A failed merge has no complete report to publish.
      [[ "$installed_dependencies" == 0 || "$command_status" == 0 ]] || break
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
    if [[ "$remove_container" == 1 ]] && ! docker rm "$container" >/dev/null; then
      echo 'Failed to remove Docker test container' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    fi
  fi
  if [[ "$orchestration_started" == 1 ]]; then
    down=(down --timeout 10 --rmi local)
    # GitHub deletes a hosted runner with its job; removing the 3 GB image there took 11 s.
    if [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]; then down=(down --timeout 10); fi
    "${compose[@]}" "${down[@]}" || {
      echo 'Failed to clean up Docker test project' >&2
      if [[ "$status" == 0 ]]; then status=1; fi
    }
    if [[ -n "$preparation_pid" && "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then docker volume rm "$project-app" >/dev/null || true; fi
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
context="$scratch/context"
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
done < "$scratch/tracked-paths" > "$scratch/source-paths"

# Both routes copy the same checked inventory. The test-image route also needs
# a local build context, while the coverage merge can stream directly to /app.
archive_source() {
  tar -C "$ROOT" --null --no-recursion -T - -cf -
}

run_container_command() {
  local status=0
  "$@" <&0 &
  exec_pid=$!
  wait "$exec_pid" || status=$?
  return "$status"
}

# The installed dependencies of a test container. CI restores this file from the Actions cache; its
# key names each input of install_dependencies.
DEPENDENCIES_ARCHIVE="$ROOT/.test-container/dependencies.tar.zst"

if [[ "$installed_dependencies" == 1 ]]; then
  [[ -s "$DEPENDENCIES_ARCHIVE" || -d "$ROOT/node_modules" && ! -L "$ROOT/node_modules" ]] || {
    echo 'run-coverage-merge: --installed-dependencies needs the node_modules directory that npm ci made' >&2
    exit 1
  }
  # Coverage blobs name each source by its path in the test image, so the tree goes to /app here too.
  container=$(docker create --init --workdir /app node:22-slim sleep infinity)
  created=1
  docker start "$container" >/dev/null
  if [[ -s "$DEPENDENCIES_ARCHIVE" ]]; then
    zstd --decompress --stdout "$DEPENDENCIES_ARCHIVE" | docker exec --interactive "$container" tar --no-same-owner -C /app -xf -
  else
    tar -C "$ROOT" -cf - node_modules | docker exec --interactive "$container" tar --no-same-owner -C /app -xf -
  fi
  {
    cat "$scratch/source-paths"
    for entry in "${entries[@]}"; do
      [[ "$entry" == input:* ]] || continue
      path=${entry#*:}
      validate_path "$path" && [[ -f "$ROOT/$path" ]] || exit 1
      printf '%s\0' "$path"
    done
  } | archive_source | docker exec --interactive "$container" tar --no-same-owner -C /app -xf -
  echo 'run-coverage-merge: the container holds the tree, its dependencies and the shard reports'
  run_container_command docker exec "$container" "$@"
  exit
fi

mkdir "$context"
archive_source < "$scratch/source-paths" | tar -C "$context" -xf -
export GIT_WARP_DOCKER_CONTEXT="$context"

DEPS_FILES=(
  docker/Dockerfile.node22-slim
  package.json
  package-lock.json
  scripts/TrailerCodecDeclarationInstaller.ts
  scripts/setup-hooks.ts
  test/fixtures/v20-reader/package.json
  test/fixtures/v20-reader/package-lock.json
)

sha256_stream() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'; else shasum -a 256 | awk '{print $1}'; fi
}

compute_deps_hash() {
  local files=() file
  for file in "${DEPS_FILES[@]}"; do
    [[ -f "$context/$file" ]] && files+=("$file")
  done
  if [[ -d "$context/patches" ]]; then
    while IFS= read -r file; do files+=("${file#$context/}"); done < <(find "$context/patches" -type f | LC_ALL=C sort)
  fi
  if [[ "${#files[@]}" -eq 0 ]]; then printf 'empty\n' | sha256_stream; return; fi
  { for file in "${files[@]}"; do printf '%s\0' "$file"; cat "$context/$file"; done; } | sha256_stream
}

# Copies the files that decide the installed dependencies, and no other file, to a new directory.
write_deps_context() {
  local target=$1 file
  mkdir -p "$target"
  for file in "${DEPS_FILES[@]}"; do
    if [[ -f "$context/$file" ]]; then mkdir -p "$target/$(dirname "$file")"; cp "$context/$file" "$target/$file"; fi
  done
  if [[ -d "$context/patches" ]]; then mkdir -p "$target/patches"; cp -R "$context/patches/." "$target/patches/"; fi
}

# Does the steps of the `deps` stage of docker/Dockerfile.node22-slim in the container $1.
install_dependencies() {
  local target=$1
  write_deps_context "$scratch/deps-context"
  tar -C "$scratch/deps-context" -cf - . | docker exec -i "$target" tar --no-same-owner -C /app -xf -
  docker exec -i "$target" sh -euf -s <<'EOF_DEPS'
    npm --prefix test/fixtures/v20-reader ci --ignore-scripts --no-audit --no-fund &
    reader=$!
    npm ci --prefer-offline --no-audit --no-fund
    wait "$reader"
    rm -rf /app/scripts /app/patches /app/package.json /app/package-lock.json
    rm -f /app/test/fixtures/v20-reader/package.json /app/test/fixtures/v20-reader/package-lock.json
EOF_DEPS
}

# The next two do the steps of the `test` stage of docker/Dockerfile.node22-slim.
# Copies the source to the container $1 and builds the distribution there. A job whose tests do not
# read dist/ sets GIT_WARP_DOCKER_DISTRIBUTION=0; a test that reads it then fails.
build_source() {
  local target=$1
  COPYFILE_DISABLE=1 tar -C "$context" --exclude=node_modules -cf - . 2>/dev/null \
    | docker exec -i "$target" tar --no-same-owner --warning=no-unknown-keyword -C /app -xf -
  docker exec -i "$target" sh -euf -s "${GIT_WARP_DOCKER_DISTRIBUTION:-1}" <<'EOF_BUILD'
    find /app -path /app/node_modules -prune -o -exec chmod a+rX {} +
    if [ "$1" = 1 ]; then npm run build --silent; fi
EOF_BUILD
}

# Gives the test container's tree a Git repository, and refuses a tree with a Git remote.
commit_source() {
  docker exec -i "$container" sh -euf -s <<'EOF'
    git init -q
    git config user.email "container@git-warp.local"
    git config user.name "Git Warp Container"
    git add -A
    git commit --allow-empty -m "seed git-warp" >/dev/null
    found=$(mktemp)
    find /app -type f -name HEAD -exec sh -euf -c '
      found=$1; shift
      for head in "$@"; do
        gitdir=${head%/HEAD}
        if [ ! -d "$gitdir/objects" ] || [ ! -d "$gitdir/refs" ]; then continue; fi
        names=$(git --git-dir="$gitdir" remote)
        for name in $names; do printf "%s: %s\n" "$gitdir" "$name" >> "$found"; done
      done' sh "$found" {} +
    if [ -s "$found" ]; then
      printf 'FATAL: hermetic image contains a git remote:\n' >&2
      cat "$found" >&2
      rm -f "$found"
      exit 1
    fi
    rm -f "$found"
EOF
}

# Installs and builds in the volume that becomes /app of the test container. This needs only
# Node.js, so it does not wait for the image with the system tools.
prepare_tree() {
  local cache=()
  # setup-node restored the npm download cache of the hosted runner. It holds published packages only.
  if [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -d "$HOME/.npm" ]]; then cache=(--volume "$HOME/.npm:/root/.npm"); fi
  docker run --detach --init --name "$preparation" --volume "$project-app:/app" ${cache[@]+"${cache[@]}"} --workdir /app \
    --env GIT_STUNTS_DOCKER=1 --env PUPPETEER_SKIP_DOWNLOAD=true node:22-slim sleep infinity >/dev/null
  if [[ -s "$DEPENDENCIES_ARCHIVE" ]]; then
    zstd --decompress --stdout "$DEPENDENCIES_ARCHIVE" | docker exec -i "$preparation" tar -C /app -xf -
  else
    install_dependencies "$preparation"
    if [[ "${GIT_WARP_DOCKER_SAVE_DEPENDENCIES:-0}" == 1 ]]; then
      mkdir -p "$(dirname "$DEPENDENCIES_ARCHIVE")"
      docker exec "$preparation" tar -C /app -cf - . | zstd --threads=0 --quiet --force -o "$DEPENDENCIES_ARCHIVE"
    fi
  fi
  build_source "$preparation"
  docker rm --force "$preparation" >/dev/null
}

ensure_deps_image() {
  local image=$1 hash=$2
  docker image inspect "$image" >/dev/null 2>&1 && return 0
  local lock_dir="${TMPDIR:-/tmp}/git-warp-deps-${hash}.lock" waited=0 owner_pid
  while ! mkdir "$lock_dir" 2>/dev/null; do
    if [[ -f "$lock_dir/pid" ]]; then
      owner_pid=$(cat "$lock_dir/pid" 2>/dev/null || true)
      if [[ -n "$owner_pid" ]] && ! kill -0 "$owner_pid" 2>/dev/null; then
        rm -rf "$lock_dir" 2>/dev/null || true
        continue
      fi
    fi
    ((waited += 1))
    if [[ "$waited" -ge 600 ]]; then
      echo "Timed out waiting for dependency image lock: $lock_dir" >&2
      exit 1
    fi
    sleep 1
  done
  deps_lock="$lock_dir"
  printf '%s\n' "$$" > "$deps_lock/pid" 2>/dev/null || true
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    local deps_ctx="$scratch/deps-context"
    write_deps_context "$deps_ctx"
    docker build --target deps --file "$deps_ctx/docker/Dockerfile.node22-slim" --tag "$image" "$deps_ctx" >/dev/null
  fi
  rm -rf "$deps_lock" 2>/dev/null || true
  deps_lock=''
}

if [[ "${GIT_WARP_DOCKER_GHA_CACHE:-0}" == 1 ]]; then
  compose=(docker compose --progress plain --project-name "$project" --file "$ROOT/docker/docker-compose.yml")
  # CI sets this after configuring Buildx and the Actions cache runtime; see the override file.
  compose+=(--file "$ROOT/docker/docker-compose.gha-cache.yml")
  if [[ "${GIT_WARP_DOCKER_GHA_CACHE_WRITE:-0}" == 1 ]]; then
    compose+=(--file "$ROOT/docker/docker-compose.gha-cache-write.yml")
  fi
  # A job that starts one container has no use for a test image. It installs the dependencies and
  # builds beside the image build, and Docker packs none of the result into image layers.
  mounts=()
  orchestration_started=1
  if [[ "${GIT_WARP_DOCKER_SINGLE_RUN:-0}" == 1 ]]; then
    compose+=(--file "$ROOT/docker/docker-compose.system-stage.yml")
    mounts=(--volume "$project-app:/app")
    prepare_tree &
    preparation_pid=$!
  fi
  # `run --build` hides the build steps; a separate build prints each step, CACHED or not (#1227).
  if [[ "${GIT_WARP_DOCKER_GHA_CACHE_WRITE:-0}" == 1 || "${GIT_WARP_DOCKER_SINGLE_RUN:-0}" == 1 ]]; then
    "${compose[@]}" build test
  else
    # The image stays on this host, so Docker does not compress it. That took 22 s of 277 s (#1662).
    # Bake reads files outside the working directory only by permission: here the copied context.
    docker buildx bake --allow "fs.read=$(cd "$context" && pwd -P)" --progress plain --file "$ROOT/docker/docker-compose.yml" --file "$ROOT/docker/docker-compose.gha-cache.yml" \
      --set "test.output=type=image,name=docker.io/library/$project-test:latest,compression=uncompressed,unpack=true" test
  fi
  "${compose[@]}" run --detach --no-deps ${mounts[@]+"${mounts[@]}"} --name "$container" test sleep infinity >/dev/null
  created=1
  if [[ -n "$preparation_pid" ]]; then
    wait "$preparation_pid"
    commit_source
  fi
else
  deps_hash=$(compute_deps_hash)
  deps_image="git-warp-deps:${deps_hash:0:16}"
  ensure_deps_image "$deps_image" "${deps_hash:0:16}"
  docker run --detach --init --name "$container" -e GIT_STUNTS_DOCKER=1 "$deps_image" sleep infinity >/dev/null
  created=1
  build_source "$container"
  commit_source
fi
if [[ "$source_history" == 1 ]]; then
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
fi
for entry in "${entries[@]}"; do
  [[ "$entry" == input:* ]] || continue
  path=${entry#*:}
  validate_path "$path" || exit 1
  docker exec "$container" mkdir -p "/app/$(dirname "$path")"
  docker cp "$ROOT/$path" "$container:/app/$path"
done
run_container_command docker exec --interactive "$container" bash scripts/run-in-docker.sh "$@"
