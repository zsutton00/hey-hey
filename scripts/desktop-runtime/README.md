# Apple Silicon desktop runtime

Build on an Apple Silicon Mac with Xcode Command Line Tools, Rustup, and Node 24 or later. The build uses the graph/search Rust toolchain and Cargo lockfile, and verifies the SHA-256 of each downloaded archive before extraction. It stages PostgreSQL 17.10 with pg_trgm and pgvector 0.8.7, Valkey 7.2.16, and graph/search with ONNX Runtime 1.31.0. The runtime targets macOS 14 or later and uses Apple system libraries and the staged Mach-O files.

From the repository root:

```sh
workspace="$(mktemp -d /tmp/heyhey-runtime.XXXXXXXX)"
bash scripts/desktop-runtime/build.sh "$workspace/runtime"
bash apps/graph-search/scripts/fetch-model.sh "$workspace/model"
node scripts/desktop-runtime/smoke.mjs "$workspace/runtime" "$workspace/model"
```

The output directory must be new. Set `HEYHEY_RUNTIME_CACHE` to reuse verified downloads and `HEYHEY_RUNTIME_CARGO_TARGET` to reuse a Cargo build cache. On a smoke failure the command prints the retained directory with the native service logs.

The smoke test copies the runtime to a different path with spaces and launches the staged binaries with a system-only PATH. It creates a disposable PostgreSQL cluster and graph/search database, loads and exercises both extensions, pings Valkey, and verifies the authenticated graph and search HTTP surfaces. It publishes a task event through Valkey and retrieves the indexed document by semantic search using the pinned model. A loopback fixture supplies only the API signing keys and project authorization.

## Manifest version 1

The manifest root is the directory containing `runtime-manifest.json`. Paths are relative to that root. The staging manifest sets `release` and the three `workers` slots to null. The component identities include the graph/search Cargo lock digest. The artifact map covers every staged runtime file and records its SHA-256 and, for Mach-O, its architecture. The model record includes the repository, revision, dimension, download paths, and expected file digests for the first-run download.

Before signing, run `node scripts/desktop-runtime/manifest.mjs verify "$runtime"` against the runtime in its packaging location. This checks the native inventory and every staged checksum against the build output.

Packaging copies the API, UI and CLI worker trees into `workers/api`, `workers/ui`, and `workers/cli`. Each tree includes its entrypoint and supporting files, including native addons. Stage the CLI build’s `dist/desktop-bridge.mjs` with its runtime dependencies `@napi-rs/keyring` and `playwright-core`. After signing nested native artifacts, supply the three entrypoints and the matching release in a descriptor outside the runtime directory. For example:

```json
{
  "api": { "release": "1.2.3", "entrypoint": "workers/api/server.js" },
  "ui": { "release": "1.2.3", "entrypoint": "workers/ui/server.js" },
  "cli": { "release": "1.2.3", "entrypoint": "workers/cli/desktop-bridge.mjs" }
}
```

```sh
node scripts/desktop-runtime/manifest.mjs finalize "$runtime" 1.2.3 "$workers_json"
node scripts/desktop-runtime/manifest.mjs verify "$runtime" 1.2.3
```

Finalize before signing the outer app so that its signature seals the finalized manifest. The finalizer requires the staged runtime file list and checks that files outside Mach-O signatures, such as PostgreSQL extension SQL, still match their staged checksums. It records SHA-256 checksums for the exact packaged bytes, including signed native workers and addons. The smoke test rejects changed SQL and unexpected runtime files, accepts a re-signed native library, and verifies that a different release fails validation.

Startup can import `verifyRuntime(runtimeDirectory, expectedRelease)` and `verifyModel(modelDirectory)` from `manifest.mjs` using Electron's embedded Node. A successful runtime check returns the manifest. Errors include a stable code and the specific artifact or release that failed. Model files belong in the writable profile, outside the signed bundle.
