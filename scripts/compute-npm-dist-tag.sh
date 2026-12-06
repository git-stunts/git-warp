#!/bin/sh
# Decides which npm dist-tag a release tag may claim.
#
# `latest` is what a bare `npm install` resolves to, so a stable tag does not
# claim it by virtue of being stable — only a version at or above the one the
# registry currently serves may. Without this, a maintenance release of an
# older major moves every new install backwards, silently and irreversibly.
#
# Usage: compute-npm-dist-tag.sh <tag-version> [package-name]
# Prints the dist-tag on stdout. Exits non-zero, printing nothing, when the
# decision cannot be made safely.
#
# Tests inject the registry answer with NPM_DIST_TAG_PROBE_OUT and
# NPM_DIST_TAG_PROBE_STATUS instead of reaching the network.
set -eu

WORKSPACE_PACKAGE="${2:-}"
PACKAGE_NAME="${WORKSPACE_PACKAGE:-@git-stunts/git-warp}"
TAG_VERSION="${1:-}"

if [ -z "$TAG_VERSION" ]; then
  echo "usage: compute-npm-dist-tag.sh <tag-version> [package-name]" >&2
  exit 2
fi

# Use npm's SemVer implementation, declared as a direct development dependency.
# Require canonical spelling; npm's tolerant leading `v` input is not a tag version.
version_order() {
  node -e '
    const semver = require("semver");
    const [left, right] = process.argv.slice(1);
    const canonical = (value) => {
      const parsed = semver.parse(value);
      return parsed !== null && value === parsed.version +
        (parsed.build.length ? "+" + parsed.build.join(".") : "");
    };
    if (!canonical(left) || !canonical(right)) {
      console.error("Refusing to compare invalid SemVer versions.");
      process.exit(1);
    }
    console.log(semver.compare(left, right));
  ' "$1" "$2"
}

version_order "$TAG_VERSION" "$TAG_VERSION" >/dev/null
prerelease="$(node -e 'const s=require("semver"); console.log(s.prerelease(process.argv[1])?.[0] ?? "")' "$TAG_VERSION")"
case "$prerelease" in
  rc)    echo "next"; exit 0 ;;
  beta)  echo "beta"; exit 0 ;;
  alpha) echo "alpha"; exit 0 ;;
  '') ;;
  *) echo "Refusing unsupported prerelease channel: $prerelease" >&2; exit 1 ;;
esac

# npm view selects latest even when the requested field is dist-tags. The
# package endpoint works when a workspace has prerelease tags and no latest.
fetch_workspace_tags() {
  escaped_name="$(node -p 'encodeURIComponent(process.argv[1]).replace(/^%40/, "@")' "$PACKAGE_NAME")"
  if ! response="$(curl --silent --show-error --max-time 15 --proto '=https' \
    --header 'Accept: application/vnd.npm.install-v1+json' \
    --write-out '\n%{http_code}' "https://registry.npmjs.org/$escaped_name")"; then
    echo "Could not read npm dist-tags for $PACKAGE_NAME." >&2
    return 1
  fi
  response_status="$(printf '%s\n' "$response" | tail -n 1)"
  case "$response_status" in
    200) printf '%s\n' "$response" | sed '$d' ;;
    404) printf '{"dist-tags":{}}\n' ;;
    *) echo "Could not read npm dist-tags for $PACKAGE_NAME (HTTP $response_status)." >&2; return 1 ;;
  esac
}

workspace_tag_probe() {
  node --input-type=module -e '
    import semver from "semver";
    import Decoder from "./src/infrastructure/adapters/NpmRegistryProbeDecoder.ts";
    const [text, tag] = process.argv.slice(1);
    const tags = new Decoder().distTags(text);
    const validVersion = (version) => {
      const parsed = semver.parse(version);
      return parsed !== null && version === parsed.version +
        (parsed.build.length ? "+" + parsed.build.join(".") : "");
    };
    if (tags === undefined || !Object.values(tags).every(validVersion)) {
      console.error("Refusing malformed npm registry package dist-tags.");
      process.exit(1);
    }
    if (Object.hasOwn(tags, tag)) {
      console.log(JSON.stringify(tags[tag]));
    }
  ' "$1" "$2"
}

if [ -n "$WORKSPACE_PACKAGE" ]; then
  workspace_tags="$(fetch_workspace_tags)"
  probe_out="$(workspace_tag_probe "$workspace_tags" latest)"
  if [ -z "$probe_out" ]; then
    echo "latest"
    exit 0
  fi
else
  if [ -n "${NPM_DIST_TAG_PROBE_OUT+x}" ]; then
    probe_out="$NPM_DIST_TAG_PROBE_OUT"
    probe_status="${NPM_DIST_TAG_PROBE_STATUS:-0}"
  else
    set +e
    probe_out="$(npm view "$PACKAGE_NAME@latest" version --json)"
    probe_status=$?
    set -e
  fi

  if [ "$probe_status" -ne 0 ]; then
    # Nothing published yet means nothing to demote.
    if node --input-type=module -e '
      import Decoder from "./src/infrastructure/adapters/NpmRegistryProbeDecoder.ts";
      process.exit(new Decoder().isMissingPackage(process.argv[1]) ? 0 : 1);
    ' "$probe_out"; then
      echo "latest"
      exit 0
    fi
    # Fail closed. Defaulting to `latest` mispublishes a back-release;
    # defaulting to a maintenance tag silently fails to promote a real one.
    # Neither is recoverable once published, and a failed release is cheap.
    echo "Could not read the published latest version of $PACKAGE_NAME:" >&2
    printf '%s\n' "$probe_out" >&2
    echo "Refusing to choose a dist-tag without knowing what 'latest' currently is." >&2
    exit 1
  fi
fi

# Decode only the structured registry stdout; stderr is diagnostic, never decision data.
registry_version() {
  node --input-type=module -e '
    import Decoder from "./src/infrastructure/adapters/NpmRegistryProbeDecoder.ts";
    const version = new Decoder().version(process.argv[1]);
    if (version === undefined) {
      console.error("Refusing malformed npm registry JSON.");
      process.exit(1);
    }
    console.log(version);
  ' "$1"
}

current_latest="$(registry_version "$probe_out")"

order="$(version_order "$TAG_VERSION" "$current_latest")"
if [ "$order" -ge 0 ]; then
  echo "latest"
else
  maintenance_tag="maintenance-v${TAG_VERSION%%.*}"
  if [ -n "$WORKSPACE_PACKAGE" ]; then
    maintenance_out="$(workspace_tag_probe "$workspace_tags" "$maintenance_tag")"
    maintenance_status=0
  elif [ -n "${NPM_MAINTENANCE_PROBE_OUT+x}" ]; then
    maintenance_out="$NPM_MAINTENANCE_PROBE_OUT"
    maintenance_status="${NPM_MAINTENANCE_PROBE_STATUS:-0}"
  else
    set +e
    maintenance_out="$(npm view "$PACKAGE_NAME" "dist-tags.$maintenance_tag" --json)"
    maintenance_status=$?
    set -e
  fi
  if [ "$maintenance_status" -ne 0 ]; then
    echo "Refusing to publish: could not read $maintenance_tag." >&2
    exit 1
  fi
  if [ -n "$maintenance_out" ]; then
    maintenance_out="$(registry_version "$maintenance_out")"
    maintenance_order="$(version_order "$TAG_VERSION" "$maintenance_out")"
    if [ "${maintenance_out%%.*}" != "${TAG_VERSION%%.*}" ] || [ "$maintenance_order" -lt 0 ]; then
      echo "Refusing to move $maintenance_tag backward from $maintenance_out to $TAG_VERSION." >&2
      exit 1
    fi
  fi
  # Not `v16` or `16.x`: both parse as the semver range >=16.0.0 <17.0.0-0,
  # so `npm install pkg@v16` resolves as a range and shadows the dist-tag.
  echo "$maintenance_tag"
fi
