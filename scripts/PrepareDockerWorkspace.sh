#!/usr/bin/env bash
# Turns the copied checkout in /app into the test workspace. The test image runs it
# after `COPY . .` (docker/Dockerfile.node22-slim), and scripts/RunDockerTestContainer.sh
# runs it in each local job container after copying the tracked files over the shared
# dependency image. Both paths therefore prepare the same workspace.
set -euo pipefail
cd /app

# A copy keeps host file modes, so a restrictive host umask (such as 027) would make
# source unreadable to the unprivileged users some tests run as. Normalize them
# before the build. The image's own npm installs already use its default umask.
find /app -path /app/node_modules -prune -o -exec chmod a+rX {} +
npm run build --silent
git init -q
git config user.email "container@git-warp.local"
git config user.name "Git Warp Container"
git add -A
git commit --allow-empty -m "seed git-warp" >/dev/null
sh /app/scripts/CheckHermeticWorkspace.sh /app
