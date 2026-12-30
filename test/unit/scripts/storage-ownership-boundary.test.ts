import { describe, expect, it } from 'vitest';
import {
  findStorageOwnershipViolations,
  forbiddenCasManagementImplementations,
  forbiddenDomainStorageReferences,
  forbiddenPlumbingOpenings,
  forbiddenPlumbingReflection,
  forbiddenRawGitObjectWrites,
  forbiddenRemovedReferences,
  forbiddenStorageModulePlacement,
} from '../../../scripts/check-storage-ownership.ts';
import StorageOwnershipSource from '../../../scripts/StorageOwnershipSource.ts';

const REPO_ROOT = new URL('../../../', import.meta.url).pathname;

describe('storage ownership boundary', () => {
  it('rejects removed symbols in arbitrary identifier positions', () => {
    const path = `${REPO_ROOT}storage-ownership-fixture.ts`;
    const violations = forbiddenRemovedReferences(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      const CasSeekCacheAdapter = 1;
      function SeekCachePort() { return CasSeekCacheAdapter; }
      const active = SeekCachePort;
      export { active as CachedValue };
    `
    )).sort();

    expect(violations).toEqual([
      'storage-ownership-fixture.ts uses CachedValue',
      'storage-ownership-fixture.ts uses CasSeekCacheAdapter',
      'storage-ownership-fixture.ts uses SeekCachePort',
    ]);
  });

  it('rejects raw storage imports and capabilities in a mutation fixture', () => {
    const path = `${REPO_ROOT}domain-storage-boundary-fixture.ts`;
    const violations = forbiddenDomainStorageReferences(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      import type { AssetHandle } from '@git-stunts/git-cas';
      type Plumbing = import('@git-stunts/plumbing').default;
      interface LeakyPort {
        writeBlob(bytes: Uint8Array): Promise<string>;
        readTree(oid: string): Promise<object>;
      }
    `
    )).sort();

    expect(violations).toEqual([
      'domain-storage-boundary-fixture.ts exposes raw storage capability readTree',
      'domain-storage-boundary-fixture.ts exposes raw storage capability writeBlob',
      'domain-storage-boundary-fixture.ts imports forbidden storage module @git-stunts/git-cas',
      'domain-storage-boundary-fixture.ts imports forbidden storage module @git-stunts/plumbing',
    ]);
  });

  it('rejects storage dependencies outside the adapter composition root', () => {
    const path = `${REPO_ROOT}src/application/storage-leak-fixture.ts`;
    const violations = forbiddenStorageModulePlacement(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      import { PageHandle } from '@git-stunts/git-cas';
      const load = () => import('@git-stunts/plumbing');
    `
    )).sort();

    expect(violations).toEqual([
      'src/application/storage-leak-fixture.ts imports @git-stunts/git-cas outside the storage adapter composition root',
      'src/application/storage-leak-fixture.ts imports @git-stunts/plumbing outside the storage adapter composition root',
    ]);
  });

  it('rejects WARP-owned RootSet, cache-index, LRU, and page-cache implementations', () => {
    const path = `${REPO_ROOT}src/infrastructure/cache-fixture.ts`;
    const violations = forbiddenCasManagementImplementations(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      class RootSet {}
      class CacheIndex {}
      class PageCache {}
      const cacheIndex = new Map();
    `
    )).sort();

    expect(violations).toEqual([
      'src/infrastructure/cache-fixture.ts implements forbidden CAS/cache management CacheIndex',
      'src/infrastructure/cache-fixture.ts implements forbidden CAS/cache management PageCache',
      'src/infrastructure/cache-fixture.ts implements forbidden CAS/cache management RootSet',
      'src/infrastructure/cache-fixture.ts implements forbidden CAS/cache management cacheIndex',
    ]);
  });

  it('rejects raw Git object writers in an AST mutation fixture', () => {
    const path = `${REPO_ROOT}raw-git-writer-fixture.ts`;
    const violations = forbiddenRawGitObjectWrites(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      plumbing.execute({ args: ['hash-object', '-w', '--stdin'] });
      plumbing.execute({ args: [\`mktree\`] });
      plumbing.execute({ command: 'git write-tree --missing-ok' });
    `
    )).sort();

    expect(violations).toEqual([
      'raw-git-writer-fixture.ts invokes raw Git object writer hash-object',
      'raw-git-writer-fixture.ts invokes raw Git object writer mktree',
      'raw-git-writer-fixture.ts invokes raw Git object writer write-tree',
    ]);
  });

  it('rejects reflection over Git plumbing in a mutation fixture', () => {
    const path = `${REPO_ROOT}plumbing-reflection-fixture.ts`;
    const violations = forbiddenPlumbingReflection(StorageOwnershipSource.parse(
      REPO_ROOT,
      path,
      `
      const execute = Reflect.get(gitPlumbing, operation);
    `
    ));

    expect(violations).toEqual(['plumbing-reflection-fixture.ts reflects over Git plumbing']);
  });

  describe('a second place that opens plumbing (#1041)', () => {
    const IMPORTS = 'fixture.ts imports what opens plumbing; use openGitPlumbing';
    const OPENS = 'fixture.ts lets git-cas open plumbing; give it openGitPlumbing';
    const check = (path: string, text: string): string[] =>
      forbiddenPlumbingOpenings(StorageOwnershipSource.parse(REPO_ROOT, `${REPO_ROOT}${path}`, text));

    it.each([
      ['the default export', "import Plumbing from '@git-stunts/plumbing';", IMPORTS],
      ['the default by name', "import { default as P } from '@git-stunts/plumbing';", IMPORTS],
      ['a namespace', "import * as plumbing from '@git-stunts/plumbing';", IMPORTS],
      ['a runner beside a passive export', "import { CommandRetryPolicy, ShellRunnerFactory } from '@git-stunts/plumbing';", IMPORTS],
      ['a dynamic import', "const { default: P } = await import('@git-stunts/plumbing');", IMPORTS],
      ['a new export of it', "export { default } from '@git-stunts/plumbing';", IMPORTS],
      ['the open of git-cas', "import Store from '@git-stunts/git-cas';\nawait Store.open({ cwd });", OPENS],
      ['the open of git-cas by another name', "import { ContentAddressableStore as S } from '@git-stunts/git-cas';\nconst open = S.open;", OPENS],
      ['the open of git-cas in a namespace', "import * as cas from '@git-stunts/git-cas';\nawait cas.default.open({ cwd });", OPENS],
      ['the open of git-cas after a dynamic import (#1650)', "const { default: Store } = await import('@git-stunts/git-cas');\nawait Store.open({ cwd });", OPENS],
      ['a dynamic import with a template (#1650)', 'const { default: P } = await import(`@git-stunts/plumbing`);', IMPORTS],
      ['the open of git-cas by a string (#1650)', "import Store from '@git-stunts/git-cas';\nawait Store['open']({ cwd });", OPENS],
      ['the open of git-cas by strings in a namespace (#1650)', "import * as cas from '@git-stunts/git-cas';\nawait cas['default']['open']({ cwd });", OPENS],
      ['a value export beside a type (#1650)', "export { type GitCatFileSession, ShellRunnerFactory } from '@git-stunts/plumbing';", IMPORTS],
      ['an export of everything (#1650)', "export * from '@git-stunts/plumbing';", IMPORTS],
      ['an export of the namespace (#1650)', "export * as plumbing from '@git-stunts/plumbing';", IMPORTS],
    ])('refuses %s', (_name, text, violation) => {
      expect(check('fixture.ts', text)).toEqual([violation]);
    });

    it.each([
      ['a type import', "import type Plumbing from '@git-stunts/plumbing';"],
      ['a type by name', "import { type GitCatFileSession } from '@git-stunts/plumbing';"],
      ['a type export', "export type { GitCatFileSession } from '@git-stunts/plumbing';"],
      ['a type export by name (#1650)', "export { type GitCatFileSession } from '@git-stunts/plumbing';"],
      ['a member of git-cas with a computed name', "import Store from '@git-stunts/git-cas';\nStore[name]();"],
      ['a type query of git-cas', "type S = import('@git-stunts/git-cas').default;"],
      ['a type query', "type P = import('@git-stunts/plumbing').default;"],
      ['the retry policy', "import { CommandRetryPolicy } from '@git-stunts/plumbing';"],
      ['an import without names', "import '@git-stunts/plumbing';"],
      ['a store on shared plumbing', "import Store from '@git-stunts/git-cas';\nnew Store({ plumbing });\nassets.open({ handle });"],
      ['another open', "import Store from './Store.ts';\nawait Store.open({ cwd });"],
    ])('admits %s', (_name, text) => {
      expect(check('fixture.ts', text)).toEqual([]);
    });

    it('admits the one shared opener', () => {
      expect(check('src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts', "import P from '@git-stunts/plumbing';")).toEqual([]);
    });
  });

  it('keeps the production tree inside the no-CAS-management boundary', () => {
    expect(findStorageOwnershipViolations(REPO_ROOT)).toEqual([]);
  });
});
