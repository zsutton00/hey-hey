# Desktop runtime

The desktop apps bundle a relocatable native runtime: PostgreSQL with pg_trgm and pgvector, a Valkey 7.2-compatible server and its client, and graph/search with ONNX Runtime. Each platform has its own build. The manifest, verification and smoke test are shared.

## Apple Silicon

Build on an Apple Silicon Mac with Xcode Command Line Tools, Rustup, and Node 24 or later. The build uses the graph/search Rust toolchain and Cargo lockfile, and verifies the SHA-256 of each downloaded archive before extraction. It stages PostgreSQL 17.10 with pg_trgm and pgvector 0.8.7, Valkey 7.2.16, and graph/search with ONNX Runtime 1.31.0. The runtime targets macOS 14 or later and uses Apple system libraries and the staged Mach-O files.

From the repository root:

```sh
workspace="$(mktemp -d /tmp/heyhey-runtime.XXXXXXXX)"
bash scripts/desktop-runtime/build.sh "$workspace/runtime"
bash apps/graph-search/scripts/fetch-model.sh "$workspace/model"
node scripts/desktop-runtime/smoke.mjs "$workspace/runtime" "$workspace/model"
```

The output directory must be new. Set `HEYHEY_RUNTIME_CACHE` to reuse verified downloads and `HEYHEY_RUNTIME_CARGO_TARGET` to reuse a Cargo build cache. On a smoke failure the command prints the retained directory with the native service logs.

The smoke test copies the runtime to a different path with spaces and non-ASCII characters and launches the staged binaries with a system-only PATH. It creates a disposable PostgreSQL cluster and graph/search database, loads and exercises both extensions, pings Valkey, and verifies the authenticated graph and search HTTP surfaces. It publishes a task event through Valkey and retrieves the indexed document by semantic search using the pinned model. A loopback fixture supplies only the API signing keys and project authorization.

## Windows x64

Build on Windows 10 or 11 x64 in PowerShell 7 with Visual Studio 2022 C++ build tools, Python 3 with `meson==1.6.1` and `ninja==1.11.1.3`, Strawberry Perl, `win_flex`/`win_bison` (winflexbison 2.5.25), MSYS2 in `C:\msys64` (or `HEYHEY_MSYS2_ROOT`), rustup and Node 24 or later. The build verifies the SHA-256 of every download, including the ONNX Runtime 1.31.0 `win_amd64` wheel and the MSYS2 runtime package. The runtime needs no Docker, WSL, Node or Java.

```powershell
$workspace = Join-Path $env:TEMP "heyhey-runtime-$(Get-Random)"
pwsh scripts/desktop-runtime/build-win32.ps1 "$workspace\runtime"
bash apps/graph-search/scripts/fetch-model.sh "$workspace/model"   # Git Bash
node scripts/desktop-runtime/smoke.mjs "$workspace\runtime" "$workspace\model"
```

The `Windows x64 desktop runtime` workflow runs the build, the smoke test and the Valkey conformance suite on a `windows-2022` runner, and uploads the runtime as `heyhey-runtime-win32-x64`.

### Valkey-compatible server

Valkey has no native Windows port. The Windows runtime builds the same pinned Valkey 7.2.16 source as macOS through the MSYS2 POSIX layer (`msys-2.0.dll`, msys2-runtime 3.6.12-1). Lua 5.1, cjson and pub/sub therefore come from Valkey's own code, not a reimplementation. Other Redis-protocol servers for Windows were not chosen. Memurai cannot be redistributed freely. Garnet implements Lua and pub/sub itself and needs a bundled .NET runtime. The tporadowski Redis port stops at Redis 5.

The server is accepted only after `apps/api/src/core/redis/__tests__/valkey-compatibility.redis.integration.test.ts` passes against it on Windows, together with the API's existing Redis pub/sub integration tests. That suite runs the API's real Lua scripts through the services that own them: both throttles, output attention, conversation phase, agent session current state, and machine-effect replay. It also runs bus delivery across replicas and websocket eviction fan-out. Set `VALKEY_COMPATIBILITY_URL` to a disposable server to run it. The workflow also runs it against upstream Valkey 7.2.16 on Linux as the reference. graph/search's pub/sub consumer is covered by the smoke test's publish-and-search step.

Compatibility evidence: **pending**. Nothing has run on Windows yet, and the full suite has not yet run against the upstream reference either. If the MSYS2 build fails the suite, the Windows plan pauses for a decision before shell, shutdown and installer work.

The MSYS2 runtime is under the LGPLv3 with the Cygwin linking exception. Its licence ships in `licenses/`. Distribution must also offer the corresponding msys2-runtime source.

### Layout and service commands

Windows has no runpaths, so every DLL sits beside the executables that load it. `postgres\lib` modules resolve through `postgres\bin`. The Visual C++ runtime (`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll`) is deployed app-locally in `postgres\bin` and `graph-search\bin`.

| Path                                                                                               | Contents                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `postgres\bin\{initdb,postgres,pg_ctl,pg_isready,psql}.exe`, `libpq.dll`                           | PostgreSQL 17.10. The executables use UTF-8 as their code page, so profiles under non-ASCII user names work. |
| `postgres\lib\{pg_trgm,vector}.dll`, `postgres\share\extension\`                                   | pg_trgm and pgvector 0.8.7                                                                                   |
| `valkey\bin\valkey-server.exe`, `valkey-cli.exe`, `msys-2.0.dll`                                   | Valkey 7.2.16 and its shutdown client                                                                        |
| `graph-search\bin\hey-hey-graph-search.exe`, `onnxruntime.dll`, `onnxruntime_providers_shared.dll` | graph/search with ONNX Runtime 1.31.0                                                                        |

Start and stop without POSIX signals:

- PostgreSQL: start with `pg_ctl start -w -D <data> -l <log> -o "-h 127.0.0.1 -p <port>"`. `postgres.exe` refuses to run with administrator rights, and `pg_ctl` drops them. Stop with `pg_ctl stop -D <data> -w -m fast`.
- Valkey: stop with `valkey-cli -h 127.0.0.1 -p <port> SHUTDOWN NOSAVE` (or `SHUTDOWN` when persistence is on), then wait for the process to exit.
- graph/search: start it with `GRAPH_SEARCH_STOP_ON_STDIN_CLOSE=1` and a standard-input pipe, then close the pipe. It stops gracefully and exits 0. Leave the variable unset elsewhere, where standard input may be empty.
- API and UI workers, and the Agent Bridge: the desktop app starts each with a private IPC channel and stops it by closing that channel. Each treats the `disconnect` event as its stop message and shuts down gracefully. The Agent Bridge normally exits on its own first, once its lifecycle owner has stopped agent work.

The desktop supervisor stops these in order (Agent Bridge, UI, graph/search, API, Valkey, PostgreSQL), each confirmed before the next, and forces termination only after that service's deadline. The deadlines live in `STOP_DEADLINES` in `apps/desktop/src/native-supervisor.ts`; their total is the shutdown budget that quit and update wait for.

The smoke test cleans up per service, on both platforms. It stops graph/search by closing its standard input and requires a clean exit, stops Valkey, closes the API fixture and stops PostgreSQL, running every step even when an earlier one fails. It skips services that never started; on Windows it asks `pg_ctl status` first, because a failed `pg_ctl start` can still leave a server running. Only exit 3 ("no server running") skips the stop. Any other probe failure, including a timeout, is reported and `pg_ctl stop -m fast` still runs. It then rethrows the original failure, or an `AggregateError` when more than one step failed.

## Manifest version 1

The manifest root is the directory containing `runtime-manifest.json`. `platform` is `darwin-arm64` or `win32-x64`, and each app accepts only its own platform (`RUNTIME_PLATFORM_MISMATCH`). The Windows components also record the MSYS2 runtime version. Paths are relative to that root. The staging manifest sets `release` and the three `workers` slots to null. The component identities include the graph/search Cargo lock digest. The artifact map covers every staged runtime file and records its SHA-256 and, for Mach-O or PE files, its architecture. The model record includes the repository, revision, dimension, download paths, and expected file digests for the first-run download.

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

Finalize before signing the outer app so that its signature seals the finalized manifest. The finalizer requires the staged runtime file list and checks that files outside Mach-O signatures, such as PostgreSQL extension SQL, still match their staged checksums. It records SHA-256 checksums for the exact packaged bytes, including signed native workers and addons. On Windows this is the bytes after Authenticode signing. The smoke test rejects changed SQL and unexpected runtime files, accepts a re-signed native library (codesign on macOS, Authenticode on Windows), and verifies that a different release fails validation.

Startup can import `verifyRuntime(runtimeDirectory, expectedRelease)` and `verifyModel(modelDirectory)` from `manifest.mjs` using Electron's embedded Node. A successful runtime check returns the manifest. Errors include a stable code and the specific artifact or release that failed. Model files belong in the writable profile, outside the signed bundle.

## Signed Windows release candidate

Run the **Windows x64 desktop runtime** workflow with an `installer_version`
such as `1.8.0`. An empty version runs only the runtime checks. The candidate
job waits for the native runtime smoke test and both Valkey conformance jobs,
then packages the runtime from that same run on a GitHub-hosted Windows runner.

The job runs in the `windows-signing` environment, which waits for the owner's
approval. It signs through Azure Artifact Signing with SignTool and the
Artifact Signing dlib. It signs in with GitHub OIDC, using a federated
credential bound to that environment. The hook fetches a fresh token for each
SignTool run, so signing late in a long build still succeeds. Set these
environment variables (no secrets): `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`,
`AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`,
`AZURE_SIGNING_PROFILE` and `HEYHEY_WINDOWS_TIMESTAMP_URL`. Artifact Signing
issues short-lived certificates, so nothing pins a thumbprint. Verification
relies on the runner's root store, which holds no test root.

The signing job verifies the setup executable's digest and Authenticode signature
before uploading it. Verify the installed binaries and exercise install, update
and uninstall during Windows release qualification. The `windows-test/**`
workflow still runs the automated installer lifecycle checks on the test-signed
build.

The artifact `heyhey-windows-candidate-VERSION-win32-x64` is kept for 90 days.
It holds the candidate encrypted to the owner's artifact certificate (a
`.tar.cms` archive) and a readable `candidate.json`. The archive contains:

- the signed setup EXE;
- `build.json` (version, source revision and installer SHA-256);
- the finalized runtime manifest;
- `signatures.json` (publisher, issuer, timestamp authority and SHA-256 of the
  setup executable);
- the Windows SDK verification transcript for the setup executable.

`candidate.json` repeats the build record and adds the run, the SHA-256 of the
archive and of the tar inside it, and the publisher, so promotion can match the
retained bytes before decrypting. Decrypt with
`openssl cms -decrypt -binary -inform DER -in ARCHIVE -inkey KEY -out candidate.tar`.

For the interactive pass on Windows 10 and 11 x64, sign in with a standard
account on a clean machine. Check the downloaded installer's SHA-256 against
`build.json` and inspect its verified publisher. Install without elevation,
open Hey Hey from setup, wait for the workspace or first-use screen, quit
cleanly, and relaunch from Start. Use the same signed build for the packaged
Windows Hello compatibility probe. Quit, uninstall with the default answer
and verify that the workspace survives reinstallation. On disposable data,
repeat with the explicit removal choice and verify that
`%LOCALAPPDATA%\HeyHey` is removed. Record the installer digest and Windows
build number with the results. To install a different private build in this
stage, uninstall the existing application and keep its workspace data.
