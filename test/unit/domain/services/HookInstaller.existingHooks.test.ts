/**
 * #1656 and #1658: no strategy of the hook installer loses or changes what another owner wrote in a hook.
 * Every case runs the real installer on real files.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

type Outcome = InstallResult['action'] | 'foreign' | 'ours' | 'not-text' | 'damaged-markers';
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
  kind('an empty file', '', [], ['installed', 'upgraded', 'appended', 'replaced']),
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

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) { rmSync(directory, { recursive: true }); } });

class HookDirectory {
  readonly path: string;
  readonly hook: string;

  constructor(content: Buffer | null) {
    const root = mkdtempSync(join(tmpdir(), 'warp-hooks-'));
    directories.push(root);
    this.path = join(root, 'hooks');
    this.hook = join(this.path, 'post-merge');
    if (content !== null) {
      mkdirSync(this.path);
      writeFileSync(this.hook, content);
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
      expect(error).toMatchObject({ code: 'E_HOOK_WOULD_BE_LOST', context: { hookPath: this.hook, strategy } });
      expect(this.files()).toEqual(before);
      return Reflect.get(Reflect.get(Object(error), 'context'), 'existing');
    }
  }

  async install(strategy: InstallStrategy): Promise<InstallResult> {
    return await createHookInstaller({ resolveHooksDir: async () => await Promise.resolve(this.path) }).install('unused', { strategy });
  }

  /** The hook and its backups, by name. */
  files(): ReadonlyMap<string, Buffer> {
    try {
      return new Map(readdirSync(this.path).map((name) => [name, readFileSync(join(this.path, name))]));
    } catch {
      return new Map();
    }
  }

  /** One file, the hook or a backup, holds every part of the other owner. */
  keeps(team: readonly Buffer[]): boolean {
    return [...this.files().values()].some((file) => team.every((bytes) => file.includes(bytes))) || team.length === 0;
  }
}

describe('each strategy on each kind of hook', () => {
  const cases = KINDS.flatMap((from) => STRATEGIES.map((strategy) => ({ from, strategy, name: from.name, outcome: from[strategy] })));

  it.each(cases)('$strategy on $name: $outcome', async ({ from, strategy, outcome }) => {
    const hooks = new HookDirectory(from.content);

    expect(await hooks.run(strategy)).toBe(outcome);

    expect(hooks.keeps(from.team)).toBe(true);
  });
});

describe('each pair of strategies in a row', () => {
  const pairs = STRATEGIES.flatMap((first) => STRATEGIES.map((second) => ({ first, second })));

  it.each(pairs)('$first, then $second, keeps every hook of another owner', async ({ first, second }) => {
    for (const from of KINDS) {
      const hooks = new HookDirectory(from.content);
      for (const strategy of [first, second]) {
        await hooks.run(strategy);
        expect(hooks.keeps(from.team), `${from.name}, after ${strategy}`).toBe(true);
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

  it('a replace leaves the hook in place when it cannot make a new backup file', async () => {
    const hooks = new HookDirectory(Buffer.from(TEAM));
    symlinkSync('missing', `${hooks.hook}.backup`);

    await expect(hooks.install('replace')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(hooks.hook, 'utf8')).toBe(TEAM);
  });

  it.each(STRATEGIES)('%s refuses a hook that cannot be read', async (strategy) => {
    const hooks = new HookDirectory(null);
    mkdirSync(hooks.hook, { recursive: true });

    await expect(hooks.install(strategy)).rejects.toMatchObject({ code: 'E_HOOK_WOULD_BE_LOST', context: { existing: 'unreadable' } });
    expect(readdirSync(hooks.path)).toEqual(['post-merge']);
  });
});
