// SPDX-License-Identifier: Apache-2.0

/** The CI test plan for one change: run every test job, or only the unit tests that read changed documents. */
export type CiTestMode = 'full' | 'docs';

/** A source file of a unit test, by repository-relative path. */
export type UnitTestSource = { readonly path: string; readonly text: string };

const DOCUMENT_ROOTS = Object.freeze(['docs/', '.github/ISSUE_TEMPLATE/']);
const DOCUMENT_FILES = Object.freeze(['LICENSE', 'NOTICE']);
const MARKDOWN_SUFFIX = '.md';
const TEST_ROOT = 'test/';
const QUOTES = Object.freeze(["'", '"', '`']);
const MARKDOWN_GLOB_PATTERN = /(?:\*|['"`])\.md['"`]/u;
const WESLEY_PATH_PATTERN = /(?:schema|wesley|sdk|vocabulary|capabilit|v19|package\.json|package-lock\.json|tsconfig|index\.js|index\.d\.ts|\.github\/workflows\/|scripts\/ci\/)/u;
const DOCKER_SMOKE_PATH_PATTERN = /(?:^docker\/|Dockerfile|scripts\/smoke-|scripts\/SmokeTest|scripts\/run-in-docker\.sh|^src\/|^bin\/|package\.json|package-lock\.json|index\.js|index\.d\.ts|\.github\/workflows\/|scripts\/ci\/)/u;

/**
 * Plans the CI test jobs from the paths a change touches.
 *
 * A change whose every path is a document (Markdown outside `test/`, anything under
 * `docs/` or `.github/ISSUE_TEMPLATE/`, `LICENSE`, `NOTICE`) does not change library code,
 * so it gets mode `docs`: no integration, BATS, Bun, Deno, or coverage run, only the unit
 * tests whose source names a changed document, one of its parent directories, or a
 * Markdown glob. A document that a non-unit test source names (an integration test or a
 * helper that runs a recipe from it, for example) gets mode `full`, and so does any other
 * path, an unknown one, or an empty change. The plan never narrows when a path is added.
 */
type SurfaceFlags = { readonly needsWesley: boolean; readonly needsDockerSmoke: boolean };

export default class CiTestPlan {
  readonly mode: CiTestMode;
  readonly unitTests: readonly string[];
  readonly needsWesley: boolean;
  readonly needsDockerSmoke: boolean;

  private constructor(
    mode: CiTestMode,
    unitTests: readonly string[],
    surfaces: SurfaceFlags,
  ) {
    this.mode = mode;
    this.unitTests = Object.freeze([...unitTests]);
    this.needsWesley = surfaces.needsWesley;
    this.needsDockerSmoke = surfaces.needsDockerSmoke;
    Object.freeze(this);
  }

  /** The plan for an event that always runs everything (push, tag, merge queue). */
  static full(): CiTestPlan {
    return new CiTestPlan('full', [], { needsWesley: true, needsDockerSmoke: true });
  }

  /**
   * The plan for a pull request that changes `paths`. `otherTestSources` are the test sources
   * outside `test/unit` (integration tests, helpers, BATS, fixtures): a document one of them
   * names is test input that only a full run exercises, so it gets the full plan.
   */
  static fromChangedPaths(
    paths: readonly string[],
    unitTestSources: readonly UnitTestSource[],
    otherTestSources: readonly UnitTestSource[] = [],
  ): CiTestPlan {
    const changed = paths.filter((path) => path.length > 0);
    if (changed.length === 0) {
      return CiTestPlan.full();
    }
    const surfaces: SurfaceFlags = {
      needsWesley: changed.some((path) => WESLEY_PATH_PATTERN.test(path)),
      needsDockerSmoke: changed.some((path) => DOCKER_SMOKE_PATH_PATTERN.test(path)),
    };
    if (!changed.every((path) => CiTestPlan.isDocument(path))) {
      return new CiTestPlan('full', [], surfaces);
    }
    if (otherTestSources.some((source) => CiTestPlan.readsAnyDocument(source.text, changed))) {
      return new CiTestPlan('full', [], surfaces);
    }
    const selected = unitTestSources
      .filter((source) => CiTestPlan.readsAnyDocument(source.text, changed))
      .map((source) => source.path)
      .sort();
    return new CiTestPlan('docs', selected, { needsWesley: false, needsDockerSmoke: false });
  }

  /** Whether `path` is a document that no runtime code reads. */
  static isDocument(path: string): boolean {
    if (DOCUMENT_FILES.includes(path) || DOCUMENT_ROOTS.some((root) => path.startsWith(root))) {
      return true;
    }
    return path.endsWith(MARKDOWN_SUFFIX) && !path.startsWith(TEST_ROOT);
  }

  /** The `GITHUB_OUTPUT` lines for this plan. */
  toOutputLines(): readonly string[] {
    return [
      `mode=${this.mode}`,
      `unit_tests=${this.unitTests.join(' ')}`,
      `needs_wesley=${String(this.needsWesley)}`,
      `needs_docker_smoke=${String(this.needsDockerSmoke)}`,
    ];
  }

  private static readsAnyDocument(text: string, documents: readonly string[]): boolean {
    if (documents.some((path) => path.endsWith(MARKDOWN_SUFFIX)) && MARKDOWN_GLOB_PATTERN.test(text)) {
      return true;
    }
    return documents.some((path) => CiTestPlan.needlesFor(path).some((needle) => CiTestPlan.namesPath(text, needle)));
  }

  private static needlesFor(path: string): readonly string[] {
    const needles = [path];
    const segments = path.split('/');
    needles.push(segments[segments.length - 1] ?? path);
    for (let length = segments.length - 1; length > 0; length -= 1) {
      needles.push(segments.slice(0, length).join('/'));
    }
    return needles;
  }

  /** Whether `text` holds `needle` as a path literal: opened by a quote or `/`, closed by a quote or `/`. */
  private static namesPath(text: string, needle: string): boolean {
    for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + 1)) {
      if (CiTestPlan.isPathBoundary(text, index - 1) && CiTestPlan.isPathBoundary(text, index + needle.length)) {
        return true;
      }
    }
    return false;
  }

  /** Whether the character at `index` of `text` can open or close a path literal. */
  private static isPathBoundary(text: string, index: number): boolean {
    const character = text[index] ?? '';
    return character === '/' || QUOTES.includes(character);
  }
}
