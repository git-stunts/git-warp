import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { seedDockerRunner } from '../../helpers/DockerRunnerFixture.ts';

const shell = execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const fixtures: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'warp Docker exports '));
  fixtures.push(directory);
  const root = join(directory, 'repository');
  const copied = join(directory, 'copied');
  const commands = join(directory, 'commands');
  for (const path of [join(root, 'scripts'), join(copied, 'coverage'), commands])
    mkdirSync(path, { recursive: true });
  seedDockerRunner(root);
  writeFileSync(join(root, 'vitest.config.ts'), 'baseline\n');
  writeFileSync(join(root, 'tracked.ts'), 'preserved source\n');
  writeFileSync(join(root, '.gitignore'), '.ratchet/\ncoverage/\n');
  git(root, 'init', '--initial-branch=main');
  git(root, 'add', 'tracked.ts', 'vitest.config.ts', '.gitignore');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-m', 'Source identity');
  writeFileSync(join(copied, 'coverage/report.txt'), 'coverage evidence\n');
  writeFileSync(join(copied, 'vitest.config.ts'), 'candidate\n');
  mkdirSync(join(copied, '.ratchet/fixture'), { recursive: true });
  writeFileSync(join(copied, '.ratchet/fixture/snapshot.json'), 'snapshot evidence\n');
  const docker = join(commands, 'docker');
  writeFileSync(docker, `#!${shell}
set -euo pipefail
echo "$1" >> "$TRACE"
record_context() {
  (cd "$1" && find . -type f | sort) > "$TRACE.context"
  cp "$1/tracked.ts" "$TRACE.tracked" 2>/dev/null || true
  if [[ -L "$1/source-link.ts" ]]; then readlink "$1/source-link.ts" > "$TRACE.link"; fi
}
for arg in "$@"; do case "$arg" in --rm|--mount|--volume|-v|--rmi) [[ "$1" == compose ]] || exit 91;; esac; done
case "$1" in
  compose)
    for arg in "$@"; do case "$arg" in --rm|--mount|--volume|-v) exit 91;; esac; done
    if [[ "$*" == *" run "* ]]; then record_context "$GIT_WARP_DOCKER_CONTEXT"; fi
    if [[ "$*" == *" down "* ]]; then
      [[ "$*" == *"--rmi local"* ]]
    fi
    echo fixture-container
    ;;
  image) [[ "$2" == inspect && "$3" == git-warp-deps:* ]];;
  run)
    [[ "$*" == *" git-warp-deps:"* ]]
    # Docker created the container but could not start it.
    if [[ "\${FAIL_RUN:-0}" == 1 ]]; then echo 'cannot start container' >&2; exit 125; fi
    echo fixture-container
    ;;
  exec)
    if [[ "$2" == --env ]]; then
      [[ "$3" == GIT_WARP_DOCKER_TIMINGS=1 ]] || exit 95
      echo "$3" > "$TRACE.prepare-env"
      set -- "$1" "\${@:4}"
    fi
    if [[ "$3" == bash && "$4" == scripts/PrepareDockerWorkspace.sh ]]; then
      # tsc prints compile errors on stdout.
      if [[ "\${FAIL_PREPARE:-0}" == 1 ]]; then echo "src/fixture.ts(1,7): error TS2322: fixture type error"; exit 2; fi
      exit 0
    fi
    if [[ "$3" == mkdir ]]; then mkdir -p "$COPIED/\${5#/app/}"; exit; fi
    if [[ "$CHANGE_HOST_CONFIG" == 1 ]]; then echo concurrent-edit > "$ROOT/vitest.config.ts"; fi
    if [[ "$SIGNAL" == 1 ]]; then
      echo "$$" > "$TRACE.client"
      kill -TERM "$PPID"
      exec sleep 30
    fi
    exit "$EXEC_STATUS"
    ;;
  stop)
    if [[ -f "$TRACE.client" ]]; then kill "$(cat "$TRACE.client")" 2>/dev/null || true; fi
    ;;
  cp)
    case "$2" in
      */context/.)
        [[ "$3" == *:/app/ ]]
        record_context "\${2%/.}"
        ;;
      */source.git/.)
        mkdir -p "$COPIED/.git"
        cp -R "$2" "$COPIED/.git/"
        ;;
      *:/app/coverage) cp -R "$COPIED/coverage" "$3";;
      *:/app/.ratchet) cp -R "$COPIED/.ratchet" "$3";;
      *:/app/vitest.config.ts) cp "$COPIED/vitest.config.ts" "$3";;
      *)
        if [[ "$3" == *:/app/* ]]; then cp "$2" "$COPIED/\${3#*:/app/}";
        else echo "Unexpected copy: $*" >&2; exit 92; fi
        ;;
    esac
    ;;
  rm) touch "$COPIED/removed";;
  *) echo "Unexpected operation: $*" >&2; exit 93;;
esac
`);
  chmodSync(docker, 0o755);
  return { directory, root, copied, commands };
}

function run(input: ReturnType<typeof fixture>, entries: string[], status = 0,
  options = { updateRatchet: false, sourceHistory: false, concurrentEdit: false, signal: false },
  route: 'local' | 'ci' = 'local', extraEnv: Record<string, string> = {}) {
  return spawnSync(shell, [join(input.root, 'scripts/RunDockerTestContainer.sh'),
    options.sourceHistory ? '1' : '0', options.updateRatchet ? '1' : '0',
    String(entries.length + 1), 'none', ...entries, '--', 'fixture-command'], {
    encoding: 'utf8', timeout: 15000,
    env: { PATH: [input.commands, dirname(process.execPath), dirname(shell)].join(delimiter),
      ROOT: input.root, COPIED: input.copied, TRACE: join(input.directory, 'trace'),
      EXEC_STATUS: String(status), CHANGE_HOST_CONFIG: options.concurrentEdit ? '1' : '0',
      SIGNAL: options.signal ? '1' : '0', GIT_WARP_DEPS_LOCK_DIR: input.directory,
      GIT_WARP_DOCKER_GHA_CACHE: route === 'ci' ? '1' : '0', ...extraEnv },
  });
}

afterEach(() => {
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('Docker artifact exports', () => {
  it('copies a selected ignored input without exporting it or exposing a mount', () => {
    const input = fixture();
    mkdirSync(join(input.root, '.ratchet/input'), { recursive: true });
    writeFileSync(join(input.root, '.ratchet/input/report.txt'), 'selected input\n');
    const result = run(input, ['input:.ratchet/input/report.txt'], 7);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(7);
    expect(readFileSync(join(input.copied, '.ratchet/input/report.txt'), 'utf8')).toBe('selected input\n');
    expect(readFileSync(join(input.root, '.ratchet/input/report.txt'), 'utf8')).toBe('selected input\n');
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });
  it('builds the image only from git ls-files paths with their working-tree content', () => {
    const input = fixture();
    writeFileSync(join(input.root, 'tracked.ts'), 'unstaged edit\n');
    writeFileSync(join(input.root, 'staged.ts'), 'staged new file\n');
    git(input.root, 'add', 'staged.ts');
    writeFileSync(join(input.root, 'untracked.ts'), 'stray\n');
    mkdirSync(join(input.root, '.graft/logs'), { recursive: true });
    writeFileSync(join(input.root, '.graft/logs/runtime.ndjson'), 'local log\n');
    writeFileSync(join(input.root, '.git/info/exclude'), '.graft/\n');
    rmSync(join(input.root, '.gitignore'));
    const result = run(input, [], 0);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(readFileSync(join(input.directory, 'trace.context'), 'utf8').trim().split('\n'))
      .toEqual(['./staged.ts', './tracked.ts', './vitest.config.ts']);
    expect(readFileSync(join(input.directory, 'trace.tracked'), 'utf8')).toBe('unstaged edit\n');
  });

  it('stages the context without host file metadata (macOS AppleDouble entries)', () => {
    const input = fixture();
    const realTar = execFileSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
    const recordingTar = join(input.commands, 'tar');
    writeFileSync(recordingTar, `#!${shell}
if [[ " $* " == *" -cf "* ]]; then echo "create COPYFILE_DISABLE=\${COPYFILE_DISABLE:-unset}" >> "$TRACE.tar"; fi
exec "${realTar}" "$@"
`);
    chmodSync(recordingTar, 0o755);
    const result = run(input, [], 0);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(input.directory, 'trace.tar'), 'utf8')).toBe('create COPYFILE_DISABLE=1\n');
    expect(readFileSync(join(input.directory, 'trace.context'), 'utf8').trim().split('\n'))
      .toEqual(['./.gitignore', './tracked.ts', './vitest.config.ts']);
  });

  it('refuses a partial Git inventory before starting Docker', () => {
    const input = fixture();
    const failingGit = join(input.commands, 'git');
    writeFileSync(failingGit, `#!${shell}
printf 'tracked.ts\\0'
echo 'fixture: inventory read failed' >&2
exit 73
`);
    chmodSync(failingGit, 0o755);
    const result = run(input, []);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(73);
    expect(result.stderr).toContain('fixture: inventory read failed');
    expect(existsSync(join(input.directory, 'trace'))).toBe(false);
  });

  it.each(['source', 'source/nested'])(
    'refuses a symlinked ancestor %s before starting Docker', (parent) => {
      const input = fixture();
      const directory = join(input.root, parent);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'tracked.ts'), 'indexed bytes\n');
      git(input.root, 'add', `${parent}/tracked.ts`);
      rmSync(directory, { recursive: true });
      const external = join(input.directory, 'outside-checkout');
      mkdirSync(external);
      writeFileSync(join(external, 'tracked.ts'), 'outside bytes\n');
      symlinkSync(external, directory);
      const result = run(input, []);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Refusing symlink ancestor in Docker context');
      expect(existsSync(join(input.directory, 'trace'))).toBe(false);
    });

  it('preserves an indexed leaf symlink without dereferencing it', () => {
    const input = fixture();
    symlinkSync('tracked.ts', join(input.root, 'source-link.ts'));
    git(input.root, 'add', 'source-link.ts');
    const result = run(input, []);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(readFileSync(join(input.directory, 'trace.link'), 'utf8')).toBe('tracked.ts\n');
  });

  it.each([0, 7])('exports reports before removal and preserves command status %i', (status) => {
    const input = fixture();
    const result = run(input, ['directory:coverage'], status);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(status);
    expect(readFileSync(join(input.root, 'coverage/report.txt'), 'utf8')).toBe('coverage evidence\n');
    expect(readFileSync(join(input.root, 'vitest.config.ts'), 'utf8')).toBe('baseline\n');
    // Local route: reuse the shared image, copy the checkout into a job container,
    // prepare it, run, export, then remove only the container.
    expect(readFileSync(join(input.directory, 'trace'), 'utf8').trim().split('\n'))
      .toEqual(['image', 'run', 'cp', 'exec', 'exec', 'stop', 'cp', 'rm']);
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });

  it('removes a job container that docker run created but could not start', () => {
    const input = fixture();
    const result = run(input, [], 0,
      { updateRatchet: false, sourceHistory: false, concurrentEdit: false, signal: false },
      'local', { FAIL_RUN: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('cannot start container');
    // No copy, prepare or export: only the removal of whatever docker run left behind.
    expect(readFileSync(join(input.directory, 'trace'), 'utf8').trim().split('\n'))
      .toEqual(['image', 'run', 'stop', 'rm']);
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });

  it('shows a failed workspace preparation on stderr and still removes the container', () => {
    const input = fixture();
    const result = run(input, [], 0,
      { updateRatchet: false, sourceHistory: false, concurrentEdit: false, signal: false },
      'local', { FAIL_PREPARE: '1' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('src/fixture.ts(1,7): error TS2322: fixture type error');
    expect(result.stdout).not.toContain('error TS2322');
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });

  it('reports each phase on stderr only when GIT_WARP_DOCKER_TIMINGS=1', () => {
    const quiet = fixture();
    const silent = run(quiet, ['directory:coverage'], 0);
    expect(silent.status, silent.stderr).toBe(0);
    expect(silent.stderr).not.toContain('[docker-timing]');
    expect(existsSync(join(quiet.directory, 'trace.prepare-env'))).toBe(false);

    const input = fixture();
    const result = run(input, ['directory:coverage'], 0,
      { updateRatchet: false, sourceHistory: true, concurrentEdit: false, signal: false },
      'local', { GIT_WARP_DOCKER_TIMINGS: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('[docker-timing]');
    const phases = [...result.stderr.matchAll(/^\[docker-timing\] ([a-z-]+) \d+\.\d{3}s$/gmu)].map((match) => match[1]);
    expect(phases).toEqual(['stage-context', 'deps-image', 'docker-run', 'docker-cp', 'prepare',
      'source-history', 'test-command', 'docker-stop', 'export', 'docker-rm']);
    // Preparation runs in the container; it gets the switch so it can time its own phases.
    expect(readFileSync(join(input.directory, 'trace.prepare-env'), 'utf8')).toBe('GIT_WARP_DOCKER_TIMINGS=1\n');
  });

  it.each([0, 7])('keeps the CI Compose route that builds and removes its own image (status %i)', (status) => {
    const input = fixture();
    const result = run(input, ['directory:coverage'], status,
      { updateRatchet: false, sourceHistory: false, concurrentEdit: false, signal: false }, 'ci');
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(status);
    expect(readFileSync(join(input.root, 'coverage/report.txt'), 'utf8')).toBe('coverage evidence\n');
    expect(readFileSync(join(input.directory, 'trace'), 'utf8').trim().split('\n'))
      .toEqual(['compose', 'exec', 'stop', 'cp', 'rm', 'compose']);
    expect(readFileSync(join(input.directory, 'trace.context'), 'utf8').trim().split('\n'))
      .toEqual(['./.gitignore', './tracked.ts', './vitest.config.ts']);
  });

  it('applies an authorized coverage update after success', () => {
    const input = fixture();
    const result = run(input, ['directory:coverage'], 0,
      { updateRatchet: true, sourceHistory: false, concurrentEdit: false, signal: false });
    expect(result.status).toBe(0);
    expect(readFileSync(join(input.root, 'vitest.config.ts'), 'utf8')).toBe('candidate\n');
  });

  it.each([[true, 0, 1], [false, 7, 7]])(
    'retains the candidate when host configuration changes or the suite fails (%j, %i)',
    (concurrentEdit, commandStatus, expectedStatus) => {
      const input = fixture();
      const result = run(input, ['directory:coverage'], commandStatus,
        { updateRatchet: true, sourceHistory: false, concurrentEdit, signal: false });
      expect(result.status).toBe(expectedStatus);
      expect(readFileSync(join(input.root, 'vitest.config.ts'), 'utf8'))
        .toBe(concurrentEdit ? 'concurrent-edit\n' : 'baseline\n');
      const evidence = join(input.root, '.ratchet/docker-results');
      const owner = readdirSync(evidence)[0];
      expect(owner).toBeDefined();
      expect(readFileSync(join(evidence, owner ?? '', 'vitest.config.ts'), 'utf8')).toBe('candidate\n');
      expect(existsSync(join(input.copied, 'removed'))).toBe(true);
    });

  it.each(['file:tracked.ts', 'file:vitest.config.ts', 'directory:../escape', 'file:a//b', 'file:.GIT/config', 'file:.GiT/config', 'file:cache/.GIT/config', 'file:NODE_MODULES/package.json', 'file:TRACKED.ts', 'file:VITEST.CONFIG.TS'])(
    'refuses unsafe or tracked export destination %s before starting Docker', (entry) => {
      const input = fixture();
      const result = run(input, [entry]);
      expect(result.status).toBe(1);
      expect(existsSync(join(input.directory, 'trace'))).toBe(false);
      expect(readFileSync(join(input.root, 'tracked.ts'), 'utf8')).toBe('preserved source\n');
    });

  it('refuses a symlink payload and still removes the container', () => {
    const input = fixture();
    symlinkSync(join(input.root, 'tracked.ts'), join(input.copied, 'coverage/link'));
    const result = run(input, ['directory:coverage']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing symlink');
    expect(readFileSync(join(input.root, 'tracked.ts'), 'utf8')).toBe('preserved source\n');
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });

  it('exports partial evidence and removes the container on termination', () => {
    const input = fixture();
    const result = run(input, ['directory:coverage'], 0,
      { updateRatchet: false, sourceHistory: false, concurrentEdit: false, signal: true });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(143);
    expect(readFileSync(join(input.root, 'coverage/report.txt'), 'utf8')).toBe('coverage evidence\n');
    expect(existsSync(join(input.copied, 'removed'))).toBe(true);
  });

  it('copies source identity and refs for snapshots while excluding graph refs and host config', () => {
    const input = fixture();
    const head = git(input.root, 'rev-parse', 'HEAD');
    git(input.root, 'update-ref', 'refs/warp/private-data', head);
    git(input.root, 'update-ref', 'refs/remotes/origin/main', head);
    git(input.root, 'tag', 'fixture-base', head);
    git(input.root, 'config', 'core.hooksPath', 'caller-hooks');
    const result = run(input, ['directory:.ratchet'], 0,
      { updateRatchet: false, sourceHistory: true, concurrentEdit: false, signal: false });
    expect(result.status).toBe(0);
    expect(git(input.copied, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(input.copied, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(input.copied, 'rev-parse', 'refs/remotes/origin/main')).toBe(head);
    expect(git(input.copied, 'rev-parse', 'refs/tags/fixture-base')).toBe(head);
    expect(git(input.copied, 'for-each-ref', 'refs/warp/')).toBe('');
    expect(git(input.copied, 'config', '--local', '--list')).not.toContain('caller-hooks');
    expect(git(input.copied, 'config', '--local', '--list')).not.toContain(input.directory);
    expect(readFileSync(join(input.root, '.ratchet/fixture/snapshot.json'), 'utf8'))
      .toBe('snapshot evidence\n');
    expect(git(input.root, 'for-each-ref', 'refs/warp/')).toContain('private-data');
  });
});
