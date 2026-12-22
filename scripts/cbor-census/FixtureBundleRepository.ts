import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import FixtureBlobSet from './FixtureBlobSet.ts';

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

  /** Every blob of the restored bundle, with the digest of the bundle file. */
  blobs(): FixtureBlobSet {
    const oids = git(this.repository, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)'])
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([, type]) => type === 'blob')
      .map(([oid = '']) => oid);
    return new FixtureBlobSet(this.bundleSha256, oids, (oid) => new Uint8Array(git(this.repository, ['cat-file', 'blob', oid])));
  }

  dispose(): void {
    rmSync(this.repository, { recursive: true, force: true });
  }
}
