import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GIT_OUTPUT_LIMIT = 64 * 1024 * 1024;

function git(repository: string, args: readonly string[]): Buffer {
  return execFileSync('git', ['-C', repository, ...args], { maxBuffer: GIT_OUTPUT_LIMIT });
}

/** A fixture bundle restored into a temporary repository, with the digest of the bundle file. */
export default class FixtureBundleRepository {
  readonly bundleSha256: string;
  private readonly repository: string;

  private constructor(bundleSha256: string, repository: string) {
    this.bundleSha256 = bundleSha256;
    this.repository = repository;
    Object.freeze(this);
  }

  static restore(bundlePath: string): FixtureBundleRepository {
    const bundleSha256 = createHash('sha256').update(readFileSync(bundlePath)).digest('hex');
    const repository = mkdtempSync(join(tmpdir(), 'git-warp-cbor-census-'));
    git(repository, ['init', '-q', '--initial-branch=fixture']);
    git(repository, ['fetch', '-q', bundlePath, '+refs/*:refs/*']);
    return new FixtureBundleRepository(bundleSha256, repository);
  }

  /** The object id of every blob in the restored bundle, sorted. */
  blobIds(): readonly string[] {
    return git(this.repository, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)'])
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([, type]) => type === 'blob')
      .map(([oid = '']) => oid)
      .sort();
  }

  read(oid: string): Uint8Array {
    return new Uint8Array(git(this.repository, ['cat-file', 'blob', oid]));
  }

  /** The bytes that the restored repository occupies on disk. */
  sizeBytes(): number {
    const sizes = git(this.repository, ['count-objects', '-v']).toString('utf8');
    const kib = [...sizes.matchAll(/^(?:size|size-pack): (\d+)$/gmu)].reduce((sum, match) => sum + Number(match[1]), 0);
    return kib * 1024;
  }

  dispose(): void {
    rmSync(this.repository, { recursive: true, force: true });
  }
}
