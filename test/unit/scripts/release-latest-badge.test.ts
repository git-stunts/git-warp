import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { isMap, isSeq, parseDocument } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RELEASE_WORKFLOW = join(ROOT, '.github', 'workflows', 'release.yml');
const STEP_NAME = 'Create / update release';
const DIST_TAG_EXPRESSION = '${{ needs.verify.outputs.npm_dist_tag }}';

/** Records each `gh` call; `gh release view` reports that no release exists yet. */
const GH_STUB = [
  '#!/bin/sh',
  'printf "%s\\n" "$*" >> "$GH_CALLS"',
  'if [ "$1" = "release" ] && [ "$2" = "view" ]; then exit 1; fi',
  'exit 0',
  '',
].join('\n');
const NODE_STUB = '#!/bin/sh\nexit 0\n';

/** The "Create / update release" step of the `github_release` job. */
class CreateReleaseStep {
  readonly env: ReadonlyMap<string, string>;
  readonly run: string;

  constructor(text: string) {
    const document = parseDocument(text);
    if (document.errors.length > 0) throw document.errors[0];
    const steps = document.getIn(['jobs', 'github_release', 'steps']);
    if (!isSeq(steps)) throw new TypeError('release.yml lost the github_release steps');
    const step = steps.items.find((item) => isMap(item) && item.get('name') === STEP_NAME);
    if (!isMap(step)) throw new TypeError(`release.yml lost the "${STEP_NAME}" step`);
    const env = step.get('env');
    if (!isMap(env)) throw new TypeError(`"${STEP_NAME}" lost its environment`);
    this.env = new Map(env.items.map((pair) => [String(pair.key), String(pair.value)]));
    this.run = String(step.get('run'));
    Object.freeze(this);
  }
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

/** Runs the step script with stub `gh` and `node`, and returns the `gh release create` call. */
async function createCall(step: CreateReleaseStep, env: Readonly<Record<string, string>>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'git-warp-release-latest-'));
  temporaryDirectories.push(directory);
  const bin = join(directory, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'gh'), GH_STUB, 'utf8');
  await writeFile(join(bin, 'node'), NODE_STUB, 'utf8');
  await chmod(join(bin, 'gh'), 0o755);
  await chmod(join(bin, 'node'), 0o755);
  const calls = join(directory, 'gh-calls');
  execFileSync('bash', ['-c', step.run], {
    cwd: directory,
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      GH_CALLS: calls,
      GH_REPO: 'git-stunts/git-warp',
      ...env,
    },
    stdio: 'pipe',
  });
  const create = (await readFile(calls, 'utf8')).split('\n').filter((line) => line.startsWith('release create '));
  expect(create).toHaveLength(1);
  return create[0] ?? '';
}

describe('GitHub Latest release badge (#1259)', () => {
  const step = new CreateReleaseStep(readFileSync(RELEASE_WORKFLOW, 'utf8'));
  const releaseEnv = (tag: string, distTag: string, prerelease: boolean): Record<string, string> => {
    const name = [...step.env].find(([, value]) => value === DIST_TAG_EXPRESSION)?.[0] ?? 'NPM_DIST_TAG';
    return { TAG: tag, IS_PRERELEASE: String(prerelease), [name]: distTag };
  };

  it('reads the computed npm dist-tag into the step environment', () => {
    expect([...step.env.values()]).toContain(DIST_TAG_EXPRESSION);
  });

  it('creates a maintenance release with --latest=false', async () => {
    const call = await createCall(step, releaseEnv('v16.0.3', 'maintenance-v16', false));
    expect(call.split(' ')).toContain('--latest=false');
    expect(call.split(' ')).not.toContain('--latest');
  });

  it('creates a current-line release with --latest', async () => {
    const call = await createCall(step, releaseEnv('v21.0.0', 'latest', false));
    expect(call.split(' ')).toContain('--latest');
    expect(call.split(' ')).not.toContain('--latest=false');
  });

  it('creates a prerelease with --prerelease and --latest=false', async () => {
    const call = await createCall(step, releaseEnv('v21.1.0-rc.1', 'next', true));
    expect(call.split(' ')).toContain('--prerelease');
    expect(call.split(' ')).toContain('--latest=false');
    expect(call.split(' ')).not.toContain('--latest');
  });
});
