# Obsidian Release Process

Obsidian expects `manifest.json`, `README.md`, the license, and the optional `icon.png` at the root of a public plugin repository. Release tags must exactly match the version, without a `v` prefix. GitHub releases attach the plugin runtime files: exactly `manifest.json`, `main.js`, and `styles.css`; the license files (`LICENSE`, `LICENSE-MIT-legacy`) stay in the source repository and `icon.png` stays at the repository root for directory branding.

## Repository topology

The BloomMD monorepo is the only development source. The plugin imports the shared Markdown
contract from `@bloommd/core/browser`; Obsidian-specific Vault, View, settings, and UI code stays in
`plugins/obsidian`.

The plugin ships from the public repository `moellenbeck-digital/bloommd-obsidian`. That repository
is a release/distribution mirror, not a second development home. Its source tree is deliberately
self-contained because the public repository is built independently by GitHub Actions. During a
mirror sync, these generated files are created from the canonical Core sources:

- `src/markdown-document.ts` — standalone snapshot of `packages/core/src/obsidian-markdown.ts`;
- `src/core-types.ts` — standalone snapshot of `packages/core/src/types.ts`;
- `MIRROR.json` — source commit, version, Core snapshot hashes, and a SHA-256 attestation of the
  exact static public release snapshot.

The public package removes the monorepo-only `@bloommd/core: workspace:*` dependency. It must never
be edited by hand. `bun.lock`, `main.js`, `styles.css`, and `release/<version>/` in the public
checkout are release/build artifacts; the root `bun.lock` remains authoritative for monorepo work.
The nested plugin lockfile and generated bundles are intentionally not tracked in the monorepo.

From the BloomMD monorepo, mirror the plugin into a checkout of the public repository:

```bash
scripts/sync-obsidian-repo.sh ../bloommd-obsidian
```

The script copies the canonical source/docs/assets, generates the standalone Core snapshots,
reinstalls the public lockfile, builds the release bundle, and runs the release contract. It
excludes `node_modules/`, `release/` and build scratch, and never copies test vaults or private
Markdown. Review the diff in the public checkout before committing and tagging.

To detect drift without changing the public checkout:

```bash
scripts/sync-obsidian-repo.sh --check ../bloommd-obsidian
```

The check compares the canonical plugin inputs, generated Core snapshots, package normalization,
and `MIRROR.json`, then runs the public release contract. A release must be synchronized from a
clean monorepo commit; the GitHub workflow rejects a mirror generated from a dirty checkout.

## Future release flow

1. Implement and review plugin/Core changes in `moellenbeck-digital/BloomMD` only.
2. Keep the plugin package version, `manifest.json`, `versions.json`, and `CHANGELOG.md` aligned.
3. Run the Core and plugin tests/typechecks in the monorepo and commit the complete source change.
4. Run `scripts/sync-obsidian-repo.sh ../bloommd-obsidian` from that commit.
5. Review the generated public diff, including `MIRROR.json` and the generated bundle.
6. Commit the public mirror, create the exact version tag without a `v` prefix, and let the public
   workflow run audit, typecheck, tests, build, hash validation, and release publication.
7. Verify the GitHub release assets and perform the clean-vault/BRAT smoke test.

The public release then has an unambiguous chain: plugin SemVer → public mirror commit/tag →
`MIRROR.json` source Git-SHA, Core SHA-256, and release-snapshot SHA-256 → generated release assets.
The public verifier recomputes the snapshot hash, so a stale or subsequently changed mirror
attestation fails before publication. A change made only in the public repository is intentionally
not part of the development workflow and is detected by the next mirror check.

## Deliberate release differences

- The canonical monorepo uses React 19. The standalone public package is normalized to React 18.3,
  matching the reviewed 0.5.4 release line and avoiding the dynamic script resources previously
  detected in Obsidian's plugin review. This is a packaging constraint, not a second implementation.
- Both the monorepo and the public build alias `react`/`react-dom` to `preact/compat` (see the
  `build` script), so neither React line is bundled into `main.js`; the React dependencies remain
  for typings and `@xyflow/react`'s peer contract. Mirror and monorepo therefore emit the same
  renderer.
- The public package has no `@bloommd/core: workspace:*` dependency. Its generated files are the
  exact Core snapshot recorded by `MIRROR.json`.
- The plugin keeps its Obsidian-specific Vault/View/settings boundary. Mobile support requires
  the exact-version touch/device matrix; collaboration remains desktop-only.

## Release checklist

1. Update `manifest.json`, `package.json`, `versions.json`, and `CHANGELOG.md` to the same version in the monorepo.
2. Run the monorepo Core/plugin tests and typechecks from the committed source.
3. Run `bun run docs:verify` in the monorepo. Correct every reported deviation in `docs/ARCHITECTURE.md` (or record it as explicitly versioned in `scripts/check-architecture-docs.ts`), then renew its `Verified against:` line with date, version and Git SHA.
4. Run the mirror sync and review the generated public diff.
5. Run `bun install --frozen-lockfile`, `bun run typecheck`, `bun run test`, and `bun run release:package` in the public checkout.
6. Run the clean-vault smoke test and test the generated files from `release/<version>/` in a desktop Obsidian installation.
7. Push the dedicated repository and create an exact version tag such as `0.5.0`.
8. Verify the GitHub release contains `manifest.json`, `main.js`, and `styles.css`, and verify `icon.png` remains at the repository root.
9. Verify `package.json` (`Elastic-2.0`) and the release snapshot identify the Elastic License 2.0; `LICENSE-MIT-legacy` (MIT, for releases through `0.8.2`) must accompany the snapshot.
10. After beta sign-off, submit the public repository through the official `obsidian-releases` process.

## 0.5.0 public beta evidence

- Version is synchronized across `manifest.json`, `package.json`, `versions.json`, and `CHANGELOG.md`.
- The release workflow runs audit, typecheck, tests, build, and the release contract before publishing assets.
- The clean-vault preparation script installs the generated `manifest.json`, `main.js`, and `styles.css` without copying private vault data.
- BRAT installation remains a manual verification step because it requires the Obsidian desktop application.

## 0.5.1 patch evidence

- Fixes Issue [Archiv #169](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/169): one `Tab` press can no longer start duplicate child mutations for the same node.
- The patch release keeps the `0.5.0` tag immutable and uses the exact tag `0.5.1`.

## 0.5.2 patch evidence

- Fixes Issue #61: newly created nodes can be named directly in the inspector.
- The title field focuses and selects the default `New node` title automatically.
- Title changes use the existing conflict-safe Markdown roundtrip and preserve node content and metadata.
- The exact `0.5.2` tag is used; earlier release tags remain immutable.

## 0.5.3 patch evidence

- Fixes Issue [Archiv #193](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/193): Obsidian community-directory review blockers are addressed.
- Leaves are no longer detached from their user-selected workspace locations during plugin unload.
- Uses Obsidian's native `ConfirmationModal`, command naming rules, declarative settings API, and `await`ed workspace navigation.
- Raises `minAppVersion` to `1.13.0`, which is the minimum for the APIs used by this release.
- React 18 removes the three dynamic script creations previously detected in the bundled `main.js`.
- The exact `0.5.3` tag must be used; earlier release tags remain immutable.

## 0.5.4 patch evidence

- Adds the dedicated `icon.png` used by the Obsidian Community Directory.
- The icon is packaged and attached to the GitHub release together with the standard plugin assets.
- The exact `0.5.4` tag must be used; earlier release tags remain immutable.

## 0.5.5 maintenance release evidence

- Version is synchronized across `manifest.json`, `package.json`, `versions.json`, and `CHANGELOG.md`.
- The plugin uses the canonical `@bloommd/core/browser` Markdown contract through the monorepo source and generated public mirror snapshot.
- The public mirror records the source commit and Core snapshot hashes in `MIRROR.json`.
- Core/plugin typechecks, tests, build, release verification, clean-vault QA, and the BRAT smoke test must pass before publication.
- The exact `0.5.5` tag must be used; earlier release tags remain immutable.

## 0.5.6 review hardening evidence

- Current-folder and resource listings traverse only the active/selected folder tree; the plugin no longer calls full-vault `getMarkdownFiles()` or `getFiles()` APIs.
- The release workflow requests GitHub OIDC attestations and signs `manifest.json`, `main.js`, and `styles.css` before publishing them.
- `icon.png` remains available at the repository root but is no longer attached as an extra GitHub release asset.
- The plugin source avoids the two unnecessary assertions reported by the Obsidian review.
- The exact `0.5.6` tag must be used; earlier release tags remain immutable.

## 0.5.7 keyboard and focus parity evidence

- Aligns Obsidian node creation, inline rename, deletion, navigation, and history focus behavior
  with the Web/Desktop interaction contract tracked in BloomMD issue [Archiv #189](https://github.com/moellenbeck-digital/BloomMD-archiv/issues/189).
- Adds stable `data-node-id` and treeitem semantics for map and outline focus restoration.
- The exact `0.5.7` tag must be used; earlier release tags remain immutable.

## 0.5.8 collaboration release evidence

- A file or folder rename migrates only the client-local layout and explicit sharing binding; Markdown, cloud document identity, tokens, and workspace rights remain unchanged.
- The clean-vault QA command builds the release from canonical source and installs `shared-runtime.js` alongside the primary bundle.
- Mirror synchronization excludes generated runtime bundles before rebuilding them in the public checkout.
- The exact `0.5.8` tag must be used; earlier release tags remain immutable.

## 0.5.9 shared-document binding evidence

- The sharing command explicitly asks whether the current local note creates a new cloud document
  or binds to a selected, existing workspace document.
- Binding reads the existing cloud document identity and version; it does not transmit a
  vault-local path and does not create a same-named duplicate.
- A local Markdown hash is retained as the binding baseline, so an existing remote divergence
  enters the normal conflict path instead of being overwritten silently.
- Core and plugin tests cover document lookup, viewer rejection, and the no-duplicate binding
  path; the release contract packages the build as `0.5.9`.

## 0.5.9 layout persistence release evidence

- Persist canvas layout changes whenever the map saves positions, view mode, collapsed branches, or viewport state.
- Keep layout data outside Markdown and compatible with the existing file/folder rename migration.
- The exact `0.5.9` tag must be used; earlier release tags remain immutable.

## 0.5.10 mirror-contract patch evidence

- Publishes the unchanged shared-document binding implementation under a new immutable tag after
  correcting the mirror source-manifest evidence.
- The release must be generated from a clean canonical commit and independently verified before tagging.
- The exact `0.5.10` tag must be used; earlier release tags remain immutable.

## 0.5.11 Obsidian review-warning cleanup

- The collaboration runtime is loaded with `import("./shared-runtime")`; the plugin source no longer
  uses a `require()` style loader.
- The suggestion modal uses `createEl`, and the release source contains no direct
  `document.createElement` call.
- Sharing command names no longer repeat the plugin name already shown by Obsidian.
- The generated Core snapshot no longer contains the two unnecessary non-null assertions reported
  for the heading parser, and shared-document callback options use function properties.
- The release verifier checks these patterns before a public tag is created.

Creating the public repository, publishing the release, and submitting it to Obsidian are external release actions and cannot be represented by local files alone.

## 0.5.12 shared-document audit identity

- Sharing and binding audit events use the server-issued workspace document UUID, not the unrelated Markdown frontmatter ID.
- Tests explicitly keep those two IDs different for both the new-share and existing-binding flows.
- The standalone mirror runs its shared-document tests with a small DOM preloader, matching the browser runtime it packages.
- The exact `0.5.12` tag must be used; earlier release tags remain immutable.

## 0.8.1 Community installation repair

- `main.js` contains the optional collaboration runtime. Initialization remains lazy, but there
  is no external runtime file: Community installs download only the three supported assets.
- The 850 KiB budget now measures the complete plugin instead of a main entrypoint excluding
  the separately required runtime (canonical build: 821.8 KiB; standalone mirror: 828.8 KiB).
- `bundle-size.test.ts` rejects extra JavaScript outputs and external modules not supplied by
  Obsidian. `release.mjs` verifies supported assets and explained ESLint directives.
- All four blocking directive comments shown in the 0.8.0 Community review have explanations.
  Canvas fallback elements use `createEl`; animation calls use `window`; the test DOM helper
  is under `scripts/` with the existing test preloads.
- Canonical typecheck, 386 plugin tests, 30 affected Core tests and 59 native/touch smoke steps
  passed in the canonical source and generated mirror. On 2026-11-30 the owner confirmed the
  exact-version physical iPad test and authorized publication; see `MOBILE-MATRIX.md` for
  the tested asset hashes. A fresh independent Community scan is still pending.
- Vault enumeration (note search/template lookup) and local storage (drawing toolbar placement)
  remain informational review recommendations; this patch does not remove these features.
