---
title: Locked dependency audit
summary: Guides maintainers through running locked dependency security audits, regenerating package-lock.json, and reviewing pinned security overrides.
type: how-to
visibility: public
created: 2026-10-07T08:18:46-07:00
---

# Locked dependency audit

Run `npm run audit:locked` against a clean installation of the committed lock. The gate audits the complete graph at severity low, including developer tools. A runtime-only audit or an advisory allowlist does not satisfy this gate.

## Lock regeneration

The declared installer remains npm 10. Its optional-peer resolver can fail with `Cannot read properties of null (reading 'edgesOut')` while resolving Vite's development tools. If that occurs, generate the lock with an isolated npm 11.21.1 invocation inside the existing COPY-based Docker worker:

```sh
npm exec --yes --package=npm@11.21.1 -- npm install --package-lock-only --ignore-scripts --no-audit --no-fund
```

This command only generates dependency metadata. Follow it with a clean `npm ci` using the declared npm 10 toolchain, with lifecycle scripts enabled, then the relevant validation and full audit. Do not change the global npm installation, disable peer resolution, or treat successful lock generation as a successful installation. Preserve the optional platform packages in the resulting lock. When upgrading a tightly coupled peer family, the old lock can also make npm report incompatible old and new family members together. Regenerate that family’s stale lock metadata in a disposable copy, retain unrelated resolutions, and let npm resolve the replacement graph. Never hand-author package integrity values or accept unresolved peers; verify the complete result with a normal clean install.

## Reviewed developer-tool overrides

The exact override set is checked by `test/unit/scripts/dependency-hygiene.test.ts`. Unexpected keys or versions fail that check. A newly reviewed security fix must retain caller compatibility evidence and the full audit; the allowlist records resolutions, not ignored advisories.

- `markdownlint-cli` uses `js-yaml` 5.4.2 for the existing reviewed YAML correction.
- `markdownlint-cli` uses `smol-toml` 1.9.0. Its current caller requests ~1.7.0, while the [reviewed advisory](https://github.com/advisories/GHSA-r4xh-jqrq-34v2) fixes quadratic key parsing in 1.9.0. Nested values and the actual CLI TOML configuration path have compatibility witnesses.
- KaTeX uses 0.18.2 across the current developer-tool callers. Their 0.16.x requests exclude the [patched trust-setting behavior](https://github.com/advisories/GHSA-238p-pmpm-9mq7). Tests retain ordinary expressions, explicit trusted links, inherited-trust refusal and mathematical SVG rendering through the real Mermaid worker.
- ESLint, its configuration-array reader, the TypeScript parser, and Markdownlint use minimatch 11.0.25. The [pattern-amplification advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) requires minimatch 11. The [wildcard compile-time advisory](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) requires 11.0.7 or later. The [repeated merge-key advisory](https://github.com/advisories/GHSA-p9q2-3w37-w9wr) requires 11.0.25 or later. ESLint 10 removes the older default-export callers that cannot accept that version; typescript-eslint 8.56.1 declares ESLint 10 support. Keep the existing `@eslint/js` 9 recommended-rule baseline until a separate policy change reviews new rules. Development linting requires Node 22.13 or later on the Node 22 line; the published runtime requirement is unchanged.
- The package tracer `@vercel/nft` uses glob 15.0.21. Its glob 13 range excludes the fixes for [absolute ignore patterns](https://github.com/advisories/GHSA-c2rc-mfgr-7g6v) and [literal path prefixes](https://github.com/advisories/GHSA-w4g8-mp59-hhc3). The earlier override addressed [traversal after cancellation](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) and [brace expansion in ignore patterns](https://github.com/advisories/GHSA-qxr8-q827-836c). Keep both checks when reviewing a new pin. The lock also resolves ws 8.23.4 within the existing puppeteer-core range. `test/unit/scripts/dependency-glob-compatibility.test.ts` exercises the real tracer with dynamically selected assets, ESLint with JavaScript and TypeScript inputs, and Markdownlint with inclusion and exclusion globs. Separate bounded child witnesses cover matcher expansion limits and cancellation during the first directory read.
- `@mapbox/node-pre-gyp`, which `@vercel/nft` loads, uses tar 8.2.3. Its `^7.4.0` request cannot reach a patched release: the [synchronous unpack advisory](https://github.com/advisories/GHSA-25mm-r35j-6hgm) covers 7.5.22 to before 8.0.0 and has no 7.x fix. Six later advisories cover releases through 8.1.5: [sparse continuation blocks](https://github.com/advisories/GHSA-hjrx-998g-jwmr), [PAX record keys](https://github.com/advisories/GHSA-9pfw-68pj-348w), [eight-digit header checksums](https://github.com/advisories/GHSA-2h56-6pjq-xv8m), [quadratic prefix splitting](https://github.com/advisories/GHSA-5vw7-xqq4-x9hg), [entry buffer disclosure](https://github.com/advisories/GHSA-q6pp-gp3x-fc7h) and [a gzip stream that fails during extraction](https://github.com/advisories/GHSA-qxp6-2fh7-hvwj). tar 8 keeps the CommonJS entry that node-pre-gyp requires and needs Node 22, which development already requires. `@vercel/nft` is the only consumer of node-pre-gyp in the root lockfile, and tracing does not load tar; `test/unit/scripts/dependency-glob-compatibility.test.ts` runs the real tracer. Nothing here runs node-pre-gyp's own `package` or `install` command, and the pin does not claim that they work with tar 8.

Source-map-js 1.2.2 is an ordinary lock update within the existing ^1.2.1 caller requests, with no override. It resolves the [indexed-map advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q). Isolated child witnesses verify refusal of an excessive section offset and bounded preservation of generated code for an accepted mapping beyond the code's end. Child execution and output have explicit limits.

Remove a security override when the upstream caller admits a compatible patched version and a clean installation, complete audit, and the corresponding compatibility witnesses pass without it. Do not remove a pin solely because a newer caller version exists; verify its dependency range. Preserve platform-specific optional-package constraints during lock generation.

The developer-tool overrides do not change production dependency versions or Git interpretation. The Zod migration separately consumes published `@git-stunts/plumbing` 3.3.3 and `@git-stunts/git-cas` 7.0.0, whose declared dependency ranges admit Zod 4.6.7 without a schema-library override. PR and source-specific results belong in their retained evidence and issue, rather than being inferred from this guide.
