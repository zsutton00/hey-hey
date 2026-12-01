# Releasing the Hey Hey CLI

This is the **manual release runbook** for the CLI. Followed start to finish, it
takes a clean checkout to a published `@hey-hey/cli` release on the npm registry.

Releases are cut by the automated **Release CLI** workflow described at the end, which
publishes the pinned image set and generates `release-manifest.json`. The procedure
below documents the npm steps that workflow performs. It is not an independent path:
`prepack` runs `scripts/verify-release-manifest.ts`, so `npm publish` fails unless a
valid `release-manifest.json` for the exact package version is present.

The CLI publishes to npm as the scoped package **`@hey-hey/cli`**. The registry
plus the published `version` is the stable identifier — `npm install @hey-hey/cli`
always resolves the latest release, and any specific release is addressable as
`@hey-hey/cli@X.Y.Z`. There is no separate canonical artifact URL to maintain.

## Prerequisites

- **An authenticated npm account** with publish rights to the `@hey-hey` scope —
  `npm whoami` should report your account, and the `@hey-hey` scope must already
  be registered to it. Scope registration is a one-time setup performed outside
  this runbook.
- **A clean checkout of `main`** at the commit you intend to release, with no
  uncommitted changes.
- **Generated contracts** for that commit: run `pnpm generate:contracts` from the
  repository root. They are not committed.

## Procedure

### 1. Bump the version

Edit `package.json` and set `version` to the new release version (semver, no
`v` prefix). Commit the bump on `main`:

```bash
git commit -am "chore: release vX.Y.Z"
```

### 2. Build the bundle

```bash
pnpm build
```

This runs the esbuild bundler (`scripts/build.mjs`), which first builds the
`ui-common` workspace package and then emits the single-file bundle to
`dist/index.mjs` (ESM, because Ink requires it). The tarball ships `dist/` and `release-manifest.json` (see the `files` field in
`package.json`), so this build must run before publishing.

### 3. Publish to npm

```bash
npm publish
```

The `prepack` lifecycle type-checks and builds before npm creates the package.
Publishing stops if the generated contracts are missing or don't match the
specifications.

This packs `dist/` plus `package.json` and uploads it to the npm registry as
`@hey-hey/cli@X.Y.Z`. The package is scoped, so it would publish privately by
default; `publishConfig.access` is set to `public` in `package.json`, which
makes `npm publish` publish it publicly without needing `--access public` on the
command line.

The runtime dependencies (such as `@napi-rs/keyring`) are declared in
`package.json` and install alongside the package when a consumer runs
`npm install @hey-hey/cli`, so the published artifact is self-sufficient.

### 4. Verify the publish

```bash
npm view @hey-hey/cli
```

Confirm the listed `version` matches the one you just published and that
`dist-tags.latest` points at it. To verify the package contents resolve and
install cleanly, install it into a scratch directory:

```bash
npm install @hey-hey/cli
```

## Automated release (images and package together)

Releases are cut by the **Release CLI** workflow (`.github/workflows/release-cli.yml`),
run manually from a `release/**` branch after the version in `package.json` is bumped.
It is gated by the protected `release` environment and needs an `NPM_TOKEN` secret.

1. Builds API, UI and graph/search images natively for `linux/amd64` and
   `linux/arm64`, and merges each into a multi-arch list tagged with the CLI version
   under `ghcr.io/zsutton00`.
2. Pins PostgreSQL (pgvector) and Redis upstream images by digest.
3. Writes `apps/cli/release-manifest.json` (generated, never committed): the CLI version
   and the digest-pinned reference for each of the five images. Install, matching
   checks and update offers read this file; nothing resolves image tags on its own.
4. Publishes `@hey-hey/cli` to npm.
5. Verifies: every manifest image pulls anonymously on both architectures, and the
   published package installs, runs `heyhey --version` and ships the same manifest.

A release can come from a later commit than the **Build images** run it ships,
and reuses that run's images when nothing they are built from has changed. A
version bump or changelog entry qualifies. The workflow stops, naming the cause,
if a later change affects an image (the web app, API, UI Common, graph and search,
the specifications or root build files) or if the release commit's contracts
differ from those the images were built with. Build the images again in that case.

Each GHCR package must be set to **public** once, after its first publish, or the
anonymous pull check fails. Agents is not part of the release set.
