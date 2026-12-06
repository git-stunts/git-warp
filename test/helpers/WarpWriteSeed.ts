import { rm } from 'node:fs/promises';
import { copiedRepository, seedRepository } from './WarpWriteFixture.ts';

/** One test's copy of a seed repository, and what the seed's build found in it. */
export type SeededCopy<T> = { readonly path: string; readonly seeded: T };

/**
 * A repository built once per test file and never changed afterwards (#1341). Each test gets
 * its own copy, so a test that alters its repository cannot reach another test. The build
 * can open Warps through the fixture's `open`, which closes them before copying the
 * repository. What the build returns must name only repository content (refs, commits,
 * attempt ids), which a copy keeps.
 */
export default class WarpWriteSeed<T> {
  readonly #build: (path: string) => Promise<T>;
  #built: Promise<{ readonly path: string; readonly seeded: T }> | null = null;

  constructor(build: (path: string) => Promise<T>) {
    this.#build = build;
  }

  /** A fresh copy of the seed; the first call builds the seed. */
  async copy(): Promise<SeededCopy<T>> {
    const building = this.#built ??= seedRepository(this.#build);
    const { path, seeded } = await building.catch((error) => {
      if (this.#built === building) {
        this.#built = null;
      }
      throw error;
    });
    return { path: await copiedRepository(path), seeded };
  }

  /** Removes the seed repository, if it was built. */
  async dispose(): Promise<void> {
    const built = this.#built;
    this.#built = null;
    if (built !== null) {
      await rm((await built).path, { recursive: true, force: true });
    }
  }
}
