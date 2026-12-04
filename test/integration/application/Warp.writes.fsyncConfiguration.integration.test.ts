import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/**
 * #1077 durability configuration witness (maintainer ruling, 2026-12-04, option 3). git-warp sets
 * no Git fsync configuration, so its loose objects and loose refs get Git's default hardening,
 * which covers packs only. The supported failure model is therefore process termination, not
 * power loss, and the write path's wording must not claim more.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const ROOT = new URL('../../../', import.meta.url).pathname;
const FSYNC_KEYS = ['core.fsync', 'core.fsyncMethod', 'core.fsyncObjectFiles'] as const;

/** Every value of `key` Git sees in `path`, in every scope, with its origin; empty when none is set. */
function configured(path: string, key: string): string {
  const result = spawnSync('git', ['config', '--show-origin', '--get-all', key], { cwd: path, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

/** The write-path sources whose comments state the write guarantee. */
const WRITE_PATH = [
  'src/domain/api/RetainedWriteReceipt.ts',
  'src/domain/api/UnretainedWriteReceipt.ts',
  'src/domain/api/IndeterminateWriteReceipt.ts',
  'src/domain/api/UnpublishedWriteReceipt.ts',
  'src/domain/api/WriteRuntime.ts',
  'src/ports/WriteAttemptJournalPort.ts',
  'src/ports/ObservationCustodyPort.ts',
  'src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts',
  'src/infrastructure/adapters/GitWriteOutcomeLedger.ts',
  'src/domain/services/write',
  'src/domain/services/custody',
];

function sourcesUnder(relative: string): string[] {
  const absolute = join(ROOT, relative);
  if (!statSync(absolute).isDirectory()) {
    return [relative];
  }
  return readdirSync(absolute).flatMap((name) => sourcesUnder(join(relative, name))).filter((name) => name.endsWith('.ts'));
}

describe('the Git fsync configuration around execute', () => {
  it('is left unset by git-warp, so loose objects and refs get only Git default hardening', async () => {
    const path = await repository();
    const warp = await open(path);
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'doc' })));
    await warp.close();

    const seen = Object.fromEntries(FSYNC_KEYS.map((key) => [key, configured(path, key)]));
    console.log(`#1077 fsync configuration after a write: ${JSON.stringify(seen)}`);
    expect(seen).toEqual({ 'core.fsync': '', 'core.fsyncMethod': '', 'core.fsyncObjectFiles': '' });
    // The write left loose objects, which Git's default `committed,-loose-object` does not harden.
    expect(spawnSync('git', ['count-objects'], { cwd: path, encoding: 'utf8' }).stdout).toMatch(/^[1-9]\d* objects/u);
  });

  it('matches the write-path wording: no write-path source claims durability', () => {
    const claims = WRITE_PATH.flatMap(sourcesUnder).flatMap((file) => readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .flatMap((line, index) => (/durabl/iu.test(line) ? [`${file}:${String(index + 1)}: ${line.trim()}`] : [])));

    expect(claims).toEqual([]);
  });

  it('is documented as a process-termination failure model, not power loss', () => {
    const operations = readFileSync(join(ROOT, 'docs/operations/README.md'), 'utf8');

    expect(operations).toContain('## Failure model: process termination, not power loss');
    expect(operations).toContain('`core.fsync=committed,-loose-object`');
    expect(operations).toContain('git-warp sets no `core.fsync`');
  });
});
