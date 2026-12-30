import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import packageJson from '../../../package.json' with { type: 'json' };
import publishTsconfig from '../../../tsconfig.publish.json' with { type: 'json' };
import { V18_MIGRATION_CLI_PACKAGE } from '../../../scripts/v18-to-v19/V18MigrationCliContract.ts';

const COMPILED = 'dist/scripts/removed-migration-command.js';

/** #1674: v21 ships one migration tool; a removed command says which published version has it. */
describe('removed migration commands', () => {
  it('names the published version and the next step, and fails', () => {
    const script = fileURLToPath(new URL('../../../scripts/removed-migration-command.ts', import.meta.url));
    const result = spawnSync(process.execPath, [script, '--repo', '.', '--graph', 'notes'], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(`npm exec --package=${V18_MIGRATION_CLI_PACKAGE} -- git-warp-v18-to-v19 --repo <path> --graph <name>`);
    expect(result.stderr).toContain('git-warp-v20-to-v21 --repo <path>');
    expect(result.stderr).toContain('docs/migrations/v21/README.md');
  });

  it('answers each removed command without a build', () => {
    expect(packageJson.bin['git-warp-v18-to-v19']).toBe(`./${COMPILED}`);
    expect(packageJson.scripts.upgrade).toBe(`node ${COMPILED}`);
    expect(packageJson.scripts['migrate:v18-to-v19']).toBe(`node ${COMPILED}`);
    expect(packageJson.files).toContain(COMPILED);
    expect(publishTsconfig.include).toContain('scripts/removed-migration-command.ts');
  });

  it('ships no script of the older tools', () => {
    expect(packageJson.files.filter((path) => path.startsWith('dist/scripts/')))
      .toEqual([COMPILED, 'dist/scripts/v20-to-v21/*.js']);
    expect(publishTsconfig.include.filter((path) => path.startsWith('scripts/')))
      .toEqual(['scripts/removed-migration-command.ts', 'scripts/v20-to-v21/migrate.ts']);
  });
});
