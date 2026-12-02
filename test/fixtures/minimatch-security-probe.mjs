import assert from 'node:assert/strict';
import console from 'node:console';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const EXPANSION_LIMIT = 8;
// Each '**/../a/b' segment doubles the patterns: 3 segments make exactly 8, 6 make 64.
const WITHIN_BUDGET_SEGMENTS = 3;
const OVER_BUDGET_SEGMENTS = 6;
const budget = { optimizationLevel: 2, braceExpandMax: EXPANSION_LIMIT };
const callers = [
  '@typescript-eslint/typescript-estree', 'eslint',
  '@eslint/config-array', 'markdownlint-cli',
];
const splitPattern = (segments) => Array(segments).fill('**/../a/b').join('/');

for (const caller of callers) {
  const callerRequire = createRequire(require.resolve(caller));
  const { Minimatch } = callerRequire('minimatch');
  const bounded = new Minimatch(splitPattern(WITHIN_BUDGET_SEGMENTS), budget);
  assert.ok(bounded.set.length <= EXPANSION_LIMIT, `${caller}: expansion budget exceeded (${bounded.set.length})`);
  // minimatch 11.0.7+ (GHSA-cf2h-pxjq-68xw) refuses an over-budget split before it allocates.
  assert.throws(
    () => new Minimatch(splitPattern(OVER_BUDGET_SEGMENTS), budget),
    { name: 'RangeError', message: /too many patterns/ },
    `${caller}: over-budget split was not refused`,
  );
  const source = new Minimatch('**/*.{js,ts}', { dot: true, optimizationLevel: 2 });
  assert.equal(source.match('nested/.hidden.ts'), true, caller);
  assert.equal(source.match('nested/readme.md'), false, caller);
}

console.log('caller matching and expansion bounds passed');
