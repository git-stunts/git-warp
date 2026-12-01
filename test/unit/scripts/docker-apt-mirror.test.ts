import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DENO_DOCKERFILE = readFileSync(join(ROOT, 'docker/Dockerfile.deno'), 'utf8');

describe('Deno test image apt mirror fallback', () => {
  it('retries downloads and falls back to the Azure Ubuntu mirror for every pocket', () => {
    expect(DENO_DOCKERFILE).toContain('apt-get -o Acquire::Retries=3 update');
    expect(DENO_DOCKERFILE).toContain('if ! apt_install; then');
    expect(DENO_DOCKERFILE).toContain("'s|http://archive.ubuntu.com/ubuntu|http://azure.archive.ubuntu.com/ubuntu|g'");
    expect(DENO_DOCKERFILE).toContain("'s|http://security.ubuntu.com/ubuntu|http://azure.archive.ubuntu.com/ubuntu|g'");
    expect(DENO_DOCKERFILE).toContain('/etc/apt/sources.list.d/ubuntu.sources');
  });

  it('installs the same packages on both paths', () => {
    const installs = DENO_DOCKERFILE.match(/ca-certificates curl git g\+\+ make python3 unzip/gu) ?? [];

    expect(installs).toHaveLength(1);
    expect(DENO_DOCKERFILE).toMatch(/^ {6}apt_install; \\$/mu);
  });
});
