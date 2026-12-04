import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Size: small. Actual scripts/DockerTimings.sh, sourced by bash.
// Oracle: opt-in phase timing prints one "[docker-timing] PHASE N.NNNs" line on stderr
// per phase with GIT_WARP_DOCKER_TIMINGS=1, and nothing otherwise.

const shell = execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const helper = resolve('scripts/DockerTimings.sh');

function timed(body: string, switchValue: string | null) {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
  if (switchValue !== null) env['GIT_WARP_DOCKER_TIMINGS'] = switchValue;
  return spawnSync(shell, ['-c', `set -euo pipefail; source "$1"; ${body}`, 'timings', helper],
    { encoding: 'utf8', env });
}

describe('Docker route phase timing', () => {
  it.each([null, '0', 'yes'])('prints nothing and keeps stdout when the switch is %s', (switchValue) => {
    const result = timed('timing_start; echo work; timing_end build', switchValue);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('work\n');
    expect(result.stderr).toBe('');
  });

  it('prints one line per phase on stderr with millisecond resolution', () => {
    const result = timed('timing_start; echo work; timing_end build; timing_start; timing_end test-command', '1');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('work\n');
    expect(result.stderr).toMatch(/^\[docker-timing\] build \d+\.\d{3}s\n\[docker-timing\] test-command \d+\.\d{3}s\n$/u);
  });

  it('falls back to whole seconds when bash has no EPOCHREALTIME', () => {
    const result = timed('unset EPOCHREALTIME; SECONDS=0; timing_start; SECONDS=2; timing_end build', '1');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('[docker-timing] build 2.000s\n');
  });

  it('times each workspace preparation phase on its own', () => {
    const prepare = readFileSync(resolve('scripts/PrepareDockerWorkspace.sh'), 'utf8');
    const ends = [...prepare.matchAll(/^timing_end (\S+)$/gmu)].map((match) => match[1]);
    expect(ends).toEqual(['prepare-chmod', 'prepare-build', 'prepare-git-seed', 'prepare-hermetic-check']);
    expect(prepare.match(/^timing_start$/gmu)).toHaveLength(ends.length);
  });
});
