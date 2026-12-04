# shellcheck shell=bash
# Opt-in phase timing for the local Docker test route. With GIT_WARP_DOCKER_TIMINGS=1,
# timing_end PHASE prints "[docker-timing] PHASE <seconds>s" on stderr: the time since
# the last timing_start. Any other value (or none) prints nothing and changes nothing.
# Sourced by scripts/RunDockerTestContainer.sh on the host and by
# scripts/PrepareDockerWorkspace.sh in the container. Bash 5 has EPOCHREALTIME
# (microseconds); an older bash falls back to whole seconds from SECONDS.
timing_started=0
timing_value=0

timing_clock() {
  if [[ -n "${EPOCHREALTIME:-}" ]]; then
    timing_value=${EPOCHREALTIME//[.,]/}
  else
    timing_value=$((SECONDS * 1000000))
  fi
}

timing_start() {
  [[ "${GIT_WARP_DOCKER_TIMINGS:-}" == 1 ]] || return 0
  timing_clock
  timing_started=$timing_value
}

timing_end() {
  [[ "${GIT_WARP_DOCKER_TIMINGS:-}" == 1 ]] || return 0
  local elapsed
  timing_clock
  elapsed=$((timing_value - timing_started))
  printf '[docker-timing] %s %d.%03ds\n' "$1" "$((elapsed / 1000000))" "$((elapsed / 1000 % 1000))" >&2
}
