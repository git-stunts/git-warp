import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Repository scripts that the local Docker route runs on the host. */
const HOST_SCRIPTS: readonly string[] = Object.freeze([
  'scripts/RunDockerTestContainer.sh',
  'scripts/DockerDepsImage.sh',
  'scripts/DockerTimings.sh',
]);

/**
 * The inputs of the `deps` stage, with stand-in content. The shared image tag is a
 * hash over these, so a fixture that rewrites one of them selects a new image.
 */
export const DEPS_INPUTS: readonly string[] = Object.freeze([
  'docker/Dockerfile.node22-slim',
  'package.json',
  'package-lock.json',
  'scripts/TrailerCodecDeclarationInstaller.ts',
  'scripts/setup-hooks.ts',
  'test/fixtures/v20-reader/package.json',
  'test/fixtures/v20-reader/package-lock.json',
  'patches/README.md',
]);

/**
 * Copies the host-side Docker route scripts into a fixture repository and writes
 * stand-in dependency inputs, so the scripts run against a controlled `docker`.
 */
export function seedDockerRunner(root: string): void {
  for (const path of HOST_SCRIPTS) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(resolve(path), join(root, path));
  }
  for (const path of DEPS_INPUTS) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `stand-in ${path}\n`);
  }
}
