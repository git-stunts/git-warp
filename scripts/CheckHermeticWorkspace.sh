#!/bin/sh
# Hermetic invariant: no repository under the workspace root (default /app) may carry
# a Git remote, so nothing in the workspace can fetch from or push to the host checkout
# or a real remote. The tracked-files copy and .dockerignore already keep host .git
# directories out; this check fails loudly if a remote ever slips in anyway.
# A Git directory is any directory with HEAD, objects/ and refs/: the .git of a
# working tree or a bare repository. find passes each path as an argument, so
# no character in a path (newline included) splits or rewrites it; paths are
# printed as literal printf data. A find or git failure fails the run instead
# of reading as "no remote".
set -eu
root=${1:-/app}
found=$(mktemp)
find "$root" -type f -name HEAD -exec sh -euf -c '
  found=$1; shift
  for head in "$@"; do
    gitdir=${head%/HEAD}
    if [ ! -d "$gitdir/objects" ] || [ ! -d "$gitdir/refs" ]; then continue; fi
    names=$(git --git-dir="$gitdir" remote)
    for name in $names; do printf "%s: %s\n" "$gitdir" "$name" >> "$found"; done
  done' sh "$found" {} +
if [ -s "$found" ]; then
  printf 'FATAL: hermetic workspace contains a git remote:\n' >&2
  cat "$found" >&2
  exit 1
fi
rm -f "$found"
echo "[hermetic] verified: no git remotes present in image"
