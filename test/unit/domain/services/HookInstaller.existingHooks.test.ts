/**
 * #1656 and #1658: no strategy of the hook installer loses or changes what another owner wrote in a hook.
 * Every case runs the real installer on real files.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHookInstaller, readCliPackageVersion } from '../../../../bin/cli/shared.ts';
import ExistingHook from '../../../../src/domain/services/ExistingHook.ts';
import type { InstallResult, InstallStrategy } from '../../../../src/domain/services/HookInstaller.ts';

const TEMPLATE = readFileSync(new URL('../../../../scripts/hooks/post-merge.sh', import.meta.url), 'utf8');
const START = '# --- @git-stunts/git-warp post-merge hook';
const END = '# --- end @git-stunts/git-warp ---';
const own = (version: string): string => TEMPLATE.replaceAll('__WARP_HOOK_VERSION__', version);
const part = (version: string): string => own(version).slice(own(version).indexOf(START)).trimEnd();
const CURRENT = readCliPackageVersion();
const OLD = '7.0.0';

const TEAM = '#!/bin/sh\necho "team"\n';
const AFTER = '\n\n  echo "team, after git-warp"  \n\n';
const COMPILED = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0xff, 0xfe, 0x80, 0x0a, 0xc3]);
const LATIN = Buffer.concat([Buffer.from('#!/bin/sh\n# caf'), Buffer.from([0xe9]), Buffer.from('\necho team\n')]);

type Outcome = InstallResult['action'] | 'empty' | 'not-executable' | 'foreign' | 'ours' | 'not-text' | 'damaged-markers';
type Kind = Readonly<{
  name: string;
  /** What is in the hook file, or `null` for no file. */
  content: Buffer | null;
  /** The bytes of another owner in it. */
  team: readonly Buffer[];
  /** The action of each strategy, or the reason of its refusal. */
  install: Outcome; upgrade: Outcome; append: Outcome; replace: Outcome;
}>;

function kind(name: string, content: string | Buffer | null, team: readonly (string | Buffer)[], outcomes: readonly [Outcome, Outcome, Outcome, Outcome]): Kind {
  const [install, upgrade, append, replace] = outcomes;
  return { name, content: content === null ? null : Buffer.from(content), team: team.map((bytes) => Buffer.from(bytes)), install, upgrade, append, replace };
}

const FOREIGN = ['foreign', 'foreign', 'appended', 'replaced'] as const;
const DAMAGED = ['ours', 'damaged-markers', 'appended', 'replaced'] as const;
const BINARY = ['foreign', 'foreign', 'not-text', 'replaced'] as const;

const KINDS: readonly Kind[] = [
  kind('no hook', null, [], ['installed', 'upgraded', 'appended', 'replaced']),
  kind('an empty file', '', [], ['empty', 'upgraded', 'appended', 'replaced']),
  kind('a file with only white space', ' \n', [], ['empty', 'upgraded', 'appended', 'replaced']),
  kind('a team hook', TEAM, [TEAM], FOREIGN),
  kind('a team hook with no last newline', TEAM.trimEnd(), [TEAM.trimEnd()], FOREIGN),
  kind('a team hook with white space at its end', `${TEAM}\n  \n\n`, [`${TEAM}\n  \n\n`], FOREIGN),
  kind('a team hook with CRLF and a byte order mark', '\uFEFF#!/bin/sh\r\necho team\r\n', ['\uFEFF#!/bin/sh\r\necho team\r\n'], FOREIGN),
  kind('a compiled hook', COMPILED, [COMPILED], BINARY),
  kind('a compiled hook that is valid UTF-8', 'team\0code', ['team\0code'], BINARY),
  kind('a team hook in Latin-1', LATIN, [LATIN], BINARY),
  kind('the current git-warp hook', own(CURRENT), [], ['ours', 'unchanged', 'appended', 'unchanged']),
  kind('an old git-warp hook', own(OLD), [], ['ours', 'upgraded', 'appended', 'replaced']),
  kind('a team hook with the current part', `${TEAM}\n${part(CURRENT)}${AFTER}`, [TEAM, AFTER], ['ours', 'unchanged', 'appended', 'replaced']),
  kind('a team hook with an old part', `${TEAM}\n${part(OLD)}${AFTER}`, [`${TEAM}\n`, AFTER], ['ours', 'upgraded', 'appended', 'replaced']),
  kind('a team hook between two old parts', `${part(OLD)}\n${TEAM}${part(OLD)}\n`, [TEAM], ['ours', 'upgraded', 'appended', 'replaced']),
  kind('a team hook in Latin-1 with an old part', Buffer.concat([LATIN, Buffer.from(part(OLD))]), [LATIN], ['ours', 'not-text', 'not-text', 'replaced']),
  kind('a damaged start marker', `${TEAM}${part(OLD).replace(START, '# ---')}${AFTER}`, [TEAM, AFTER], DAMAGED),
  kind('a damaged end marker', `${TEAM}${part(OLD).replace(END, '')}${AFTER}`, [TEAM, AFTER], DAMAGED),
  kind('no markers', `${TEAM}# warp-hook-version: ${OLD}\n${AFTER}`, [TEAM, AFTER], DAMAGED),
  kind('team text on the line of the end marker', `${part(OLD)} && echo team\n`, [' && echo team'], DAMAGED),
  kind('a damaged end marker before a second part', `${part(OLD).replace(END, '')}\n${TEAM}${part(OLD)}\n`, [TEAM], DAMAGED),
  kind('a damaged end marker before a part with no version line', `${part(OLD).replace(END, '')}\n${TEAM}${part(OLD).replace('# warp-hook-version:', '#')}\n`, [TEAM], DAMAGED),
  kind('two damaged markers around the team text', `${part(OLD).replace(END, '')}\n${TEAM}${part(OLD).replace(START, '# ---')}\n`, [TEAM], DAMAGED),
];
const STRATEGIES: readonly InstallStrategy[] = ['install', 'upgrade', 'append', 'replace'];
const MODES = [0o755, 0o700, 0o555, 0o644] as const;
const octal = (mode: number): string => mode.toString(8).padStart(4, '0');

/** The outcome for a hook that Git does not run. Only a file with nothing of another owner may be switched on. */
function whenNotExecutable(from: Kind, strategy: InstallStrategy): Outcome {
  const outcome = from[strategy];
  const isEdit = outcome === 'upgraded' || outcome === 'appended' || outcome === 'unchanged';
  if (strategy === 'append') {
    return outcome === 'appended' && (from.content ?? Buffer.alloc(0)).toString().trim() !== '' ? 'not-executable' : outcome;
  }
  if (strategy === 'upgrade' && isEdit && from.team.length > 0) { return 'not-executable'; }
  return outcome === 'unchanged' ? ACTION_THAT_SWITCHES_ON[strategy] : outcome;
}
const ACTION_THAT_SWITCHES_ON: Readonly<Record<InstallStrategy, Outcome>> = { install: 'installed', upgrade: 'upgraded', append: 'appended', replace: 'replaced' };

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) { rmSync(directory, { recursive: true }); } });

type HookFile = Readonly<{ bytes: Buffer; mode: string }>;

class HookDirectory {
  readonly path: string;
  readonly hook: string;

  constructor(content: Buffer | null, mode = 0o755) {
    const root = mkdtempSync(join(tmpdir(), 'warp-hooks-'));
    directories.push(root);
    this.path = join(root, 'hooks');
    this.hook = join(this.path, 'post-merge');
    if (content !== null) {
      mkdirSync(this.path);
      writeFileSync(this.hook, content);
      chmodSync(this.hook, mode);
    }
  }

  /** The action, or the reason of the refusal. */
  async run(strategy: InstallStrategy): Promise<Outcome> {
    const before = this.files();
    try {
      const { action } = await this.install(strategy);
      if (action === 'unchanged') { expect(this.files()).toEqual(before); }
      return action;
    } catch (error) {
      expect(this.files()).toEqual(before);
      const existing = Reflect.get(Reflect.get(Object(error), 'context'), 'existing');
      const code = existing === 'not-executable' ? 'E_HOOK_NOT_EXECUTABLE' : 'E_HOOK_WOULD_BE_LOST';
      expect(error).toMatchObject({ code, context: { hookPath: this.hook, strategy } });
      return existing;
    }
  }

  async install(strategy: InstallStrategy): Promise<InstallResult> {
    return await createHookInstaller({ resolveHooksDir: async () => await Promise.resolve(this.path) }).install('unused', { strategy });
  }

  /** The hook and its backups, by name. */
  files(): ReadonlyMap<string, HookFile> {
    try {
      return new Map(readdirSync(this.path).map((name) => [name, { bytes: readFileSync(join(this.path, name)), mode: octal(statSync(join(this.path, name)).mode & 0o7777) }]));
    } catch {
      return new Map();
    }
  }

  /** One file, the hook or a backup, holds every part of the other owner. */
  keeps(team: readonly Buffer[]): boolean {
    return [...this.files().values()].some((file) => team.every((bytes) => file.bytes.includes(bytes))) || team.length === 0;
  }
}

describe('each strategy on each kind of hook', () => {
  const cases = MODES.flatMap((mode) => KINDS.flatMap((from) => STRATEGIES.map((strategy) => ({
    from, strategy, mode, modeName: octal(mode), name: from.name, outcome: mode === 0o644 ? whenNotExecutable(from, strategy) : from[strategy],
  }))));

  it.each(cases)('$strategy on $name, mode $modeName: $outcome', async ({ from, strategy, mode, modeName, outcome }) => {
    const hooks = new HookDirectory(from.content, mode);

    expect(await hooks.run(strategy)).toBe(outcome);

    expect(hooks.keeps(from.team)).toBe(true);
    const files = hooks.files();
    const switchedOn = mode === 0o644 && outcome === ACTION_THAT_SWITCHES_ON[strategy];
    if (from.content !== null) { expect(files.get('post-merge')?.mode).toBe(switchedOn ? '0755' : modeName); }
    if (from.content === null) { expect(files.get('post-merge')?.mode).toBe('0755'); }
    const backup = files.get('post-merge.backup');
    if (backup !== undefined) { expect(backup).toEqual({ bytes: from.content, mode: modeName }); }
  });
});

describe('each pair of strategies in a row', () => {
  const pairs = STRATEGIES.flatMap((first) => STRATEGIES.map((second) => ({ first, second })));

  it.each(pairs)('$first, then $second, keeps every hook of another owner', async ({ first, second }) => {
    for (const { from, mode } of MODES.flatMap((mode) => KINDS.map((from) => ({ from, mode })))) {
      const hooks = new HookDirectory(from.content, mode);
      for (const strategy of [first, second]) {
        await hooks.run(strategy);
        expect(hooks.keeps(from.team), `${from.name}, mode ${octal(mode)}, after ${strategy}`).toBe(true);
      }
    }
  });
});

describe('what the strategies write', () => {
  it('an upgrade changes only the part of git-warp', async () => {
    const hooks = new HookDirectory(Buffer.from(`${TEAM}\n${part(OLD)}${AFTER}`));

    await hooks.install('upgrade');

    expect(readFileSync(hooks.hook, 'utf8')).toBe(`${TEAM}\n${part(CURRENT)}${AFTER}`);
  });

  it('an upgrade to a hook without markers has no part to write', () => {
    expect(ExistingHook.upgrade(own(OLD), TEAM)).toBeNull();
  });

  it.each([TEAM, TEAM.trimEnd()])('an append and an upgrade at the same version leave the team hook %j and say that nothing changed', async (team) => {
    const hooks = new HookDirectory(Buffer.from(team));
    await hooks.install('append');
    const appended = readFileSync(hooks.hook, 'utf8');

    expect((await hooks.install('upgrade')).action).toBe('unchanged');
    expect(readFileSync(hooks.hook, 'utf8')).toBe(appended);
    expect(appended.startsWith(team)).toBe(true);
  });

  it('each replace has its own backup, with the bytes of the hook', async () => {
    const hooks = new HookDirectory(COMPILED);
    const backups: (string | undefined)[] = [];
    for (const next of [TEAM, LATIN, null]) {
      backups.push((await hooks.install('replace')).backupPath);
      if (next !== null) { writeFileSync(hooks.hook, next); }
    }

    expect(backups).toEqual([`${hooks.hook}.backup`, `${hooks.hook}.backup.1`, `${hooks.hook}.backup.2`]);
    expect(backups.map((backup) => readFileSync(String(backup)))).toEqual([COMPILED, Buffer.from(TEAM), LATIN]);
    expect(readFileSync(hooks.hook, 'utf8')).toBe(own(CURRENT));
  });

  it.each(['append', 'upgrade'] as const)('%s adds no executable bit to a hook that its owner can execute', async (strategy) => {
    const hooks = new HookDirectory(Buffer.from(`${TEAM}\n${part(OLD)}\n`), 0o744);

    await hooks.install(strategy);

    expect(hooks.files().get('post-merge')?.mode).toBe('0744');
  });

  it('a backup has every bit of the mode, also a bit that the umask removes from a new file', async () => {
    const hooks = new HookDirectory(Buffer.from(TEAM), 0o777);

    await hooks.install('replace');

    expect(hooks.files().get('post-merge.backup')).toEqual({ bytes: Buffer.from(TEAM), mode: '0777' });
  });

  it('a replace leaves the hook in place when it cannot make a new backup file', async () => {
    const hooks = new HookDirectory(Buffer.from(TEAM));
    symlinkSync('missing', `${hooks.hook}.backup`);

    await expect(hooks.install('replace')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(hooks.hook, 'utf8')).toBe(TEAM);
  });

  it.each(['append', 'upgrade'] as const)('the refusal of %s on a hook that is not executable says what to do', async (strategy) => {
    const hooks = new HookDirectory(Buffer.from(`${TEAM}\n${part(OLD)}\n`), 0o600);

    await expect(hooks.install(strategy)).rejects.toThrow(/make it executable \(chmod \+x\).*use the strategy 'replace'/u);
  });

  it.each([['win32', 'appended'], ['linux', 'E_HOOK_NOT_EXECUTABLE'], ['darwin', 'E_HOOK_NOT_EXECUTABLE']] as const)('the installer of the CLI on %s: an append to a hook with no executable bit gives %s', async (platform, expected) => {
    const hooks = new HookDirectory(Buffer.from(TEAM), 0o644);
    const installer = createHookInstaller({ resolveHooksDir: async () => await Promise.resolve(hooks.path) }, platform);

    expect(await installer.install('unused', { strategy: 'append' }).then(({ action }) => action, (error) => error.code)).toBe(expected);
  });

  it.each([[0o600, '0700'], [0o640, '0750'], [0o444, '0555']])('a hook of git-warp with the mode %o gets executable bits only where it can be read', async (mode, expected) => {
    const hooks = new HookDirectory(Buffer.from(own(CURRENT)), mode);

    expect(await hooks.install('replace')).toMatchObject({ action: 'replaced' });
    expect([...hooks.files()]).toEqual([['post-merge', { bytes: Buffer.from(own(CURRENT)), mode: expected }]]);
  });

  it.each(STRATEGIES)('%s creates the hook only where there is no file', async (strategy) => {
    const hooks = new HookDirectory(null);
    mkdirSync(hooks.path);
    // Not there for a read, but there for an exclusive write, as a hook that appears in between.
    symlinkSync('missing', hooks.hook);

    await expect(hooks.install(strategy)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(existsSync(join(hooks.path, 'missing'))).toBe(false);
  });

  it.each(STRATEGIES)('%s refuses a hook that cannot be read', async (strategy) => {
    const hooks = new HookDirectory(null);
    mkdirSync(hooks.hook, { recursive: true });

    await expect(hooks.install(strategy)).rejects.toMatchObject({ code: 'E_HOOK_WOULD_BE_LOST', context: { existing: 'unreadable' } });
    expect(readdirSync(hooks.path)).toEqual(['post-merge']);
  });
});
