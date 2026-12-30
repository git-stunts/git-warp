#!/usr/bin/env bash
# Take repositories of published older versions to v21 along the shipped guide (#1674).
# Requires Bash >=5.2, the COPY test image and the npm registry.
# Arguments: checkout root, consumer directory with the installed v21 package, new work directory.
# The caller owns and removes the work directory.
readonly GRAPH=notes

# Prints the commands of one marked block of the shipped guide, for this graph.
guide_commands() {
  local guide=$1 marker=$2
  awk -v marker="<!-- $marker -->" '
    index($0, marker) { found = 1; next }
    found && /^ *```bash$/ { inside = 1; next }
    inside && /^ *```$/ { exit }
    inside { sub(/^ +/, ""); print }
  ' "$guide" | sed "s/<graph-name>/$GRAPH/g"
}

install_older() {
  local directory=$1
  shift
  mkdir -p "$directory"
  npm --prefix "$directory" install --silent --no-audit --no-fund "$@"
}

# Leaves the repository in <case>/team-repo and the answers of the old version in <case>/before.json.
write_repository() {
  local root=$1 installed=$2 directory=$3
  mkdir -p "$directory"
  cp "$root/test/fixtures/older-version-repository.mjs" "$installed/"
  node "$installed/older-version-repository.mjs" "$directory/team-repo" "$GRAPH" >"$directory/before.json"
}

refs_of() {
  git -C "$1" for-each-ref --format='%(refname) %(objectname)'
}

# Runs the older tool as the guide gives it, without its question, and prints its exit status.
run_older_tool() {
  local directory=$1 command=$2 status=0
  (cd -- "$directory" && npm_config_yes=true bash -c "$command --yes") >"$directory/older-tool.txt" 2>&1 || status=$?
  printf '%s\n' "$status"
}

# The older tool must refuse with this text and change no ref.
expect_refusal() {
  local directory=$1 command=$2 text=$3 before after status
  before=$(refs_of "$directory/team-repo")
  status=$(run_older_tool "$directory" "$command")
  if [[ $status == 0 ]] || ! grep -qF -- "$text" "$directory/older-tool.txt"; then
    cat "$directory/older-tool.txt" >&2
    printf 'the older tool exited %s; expected the refusal: %s\n' "$status" "$text" >&2
    return 1
  fi
  after=$(refs_of "$directory/team-repo")
  [[ $before == "$after" ]]
}

# Follows the two commands of the guide, then compares the answers of v21 with the old answers.
follow_guide() {
  local consumer=$1 directory=$2 name=$3 older=$4 current=$5 status
  status=$(run_older_tool "$directory" "$older")
  if [[ $status != 0 ]]; then
    cat "$directory/older-tool.txt" >&2
    return 1
  fi
  # The guide writes ./team-repo; npx must find the v21 package of the consumer.
  (cd -- "$consumer" && bash -c "${current/.\/team-repo/"$directory/team-repo"}") >"$directory/current-tool.txt"
  (cd -- "$consumer" && node packed-older-version-answers.mjs "$directory/team-repo" "$GRAPH") >"$directory/after.json"
  diff -u "$directory/before.json" "$directory/after.json"
  printf '%s: v21 gives the same answers\n' "$name"
}

# A removed command must exit 1 and name the published version.
expect_removed() {
  local output
  if output=$("$@" 2>&1); then
    printf 'a removed command succeeded: %s\n' "$*" >&2
    return 1
  fi
  [[ $output == *'npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19'* ]] || {
    printf '%s\n' "$output" >&2
    return 1
  }
}

main() {
  if ((BASH_VERSINFO[0] < 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] < 2))); then
    printf 'smoke-packed-older-versions requires Bash >=5.2; got %s\n' "$BASH_VERSION" >&2
    return 2
  fi
  set -euo pipefail
  shopt -s inherit_errexit
  local script_directory
  script_directory=$(dirname -- "$0")
  # shellcheck source=SmokeTestDockerEntry.sh
  source "$script_directory/SmokeTestDockerEntry.sh"
  if [[ $# != 3 ]]; then
    printf 'Usage: smoke-packed-older-versions.sh <checkout> <consumer> <work-directory>\n' >&2
    return 2
  fi
  local root=$1 consumer=$2 work=$3
  local package_dir=$consumer/node_modules/@git-stunts/git-warp
  local guide=$package_dir/docs/migrations/v21/README.md
  local path derived name
  mkdir -p "$work"

  expect_removed npx --prefix "$consumer" --no-install git-warp-v18-to-v19 --repo . --graph "$GRAPH"
  expect_removed npm --prefix "$package_dir" run upgrade -- --repo .
  expect_removed npm --prefix "$package_dir" run migrate:v18-to-v19

  path=$(guide_commands "$guide" older-version-path)
  derived=$(guide_commands "$guide" older-version-derived-refs)
  local -a commands
  mapfile -t commands <<<"$path"
  [[ ${#commands[@]} == 2 && ${commands[0]} == 'npm exec --package='* && ${commands[1]} == 'npx git-warp-v20-to-v21 '* ]]

  cp "$root/test/fixtures/packed-older-version-answers.mjs" "$consumer/"
  install_older "$work/v16" @git-stunts/git-warp@16.0.2
  install_older "$work/v18" @git-stunts/git-warp@18.2.1
  # The v16-to-v17 tool of 17.0.0 fails with later versions of plumbing than this one.
  install_older "$work/v17" @git-stunts/git-warp@17.0.0 @git-stunts/plumbing@3.0.3
  for name in v16 v17 v18; do
    write_repository "$root" "$work/$name" "$work/from-$name"
    follow_guide "$consumer" "$work/from-$name" "$name" "${commands[@]}"
  done

  # The refs that the guide names: a checkpoint that the v16-to-v17 tool wrote again, and a v16 cache.
  local upgraded=$work/upgraded-v16 blob
  write_repository "$root" "$work/v16" "$upgraded"
  node "$work/v17/node_modules/@git-stunts/git-warp/dist/scripts/upgrade-v16-to-v17.js" \
    --repo "$upgraded/team-repo" >"$upgraded/upgrade.txt"
  expect_refusal "$upgraded" "${commands[0]}" 'is outside rewritten writer history'
  blob=$(git -C "$upgraded/team-repo" hash-object -w --stdin <<<'{}')
  git -C "$upgraded/team-repo" update-ref "refs/warp/$GRAPH/seek-cache" "$blob"
  expect_refusal "$upgraded" "${commands[0]}" \
    "unsupported graph ref blocks v18-to-v19 migration: refs/warp/$GRAPH/seek-cache"
  (cd -- "$upgraded" && bash -euc "$derived")
  follow_guide "$consumer" "$upgraded" 'v16 after the v16-to-v17 tool' "${commands[@]}"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
