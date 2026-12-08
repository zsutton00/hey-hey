import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  open,
  readFile,
  readdir,
  rename,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const manifestName = "runtime-manifest.json";
const workerNames = ["api", "ui", "cli"];
const nativeRoots = ["postgres", "valkey", "graph-search", "licenses"];
const sharedVersions = {
  postgresql: "17.10",
  pgvector: "0.8.7",
  valkey: "7.2.16",
  onnxRuntime: "1.31.0",
};

/**
 * Each platform's app accepts only a runtime staged for its own platform.
 * Windows has no runpaths, so DLLs sit beside the executables that load them.
 */
const platforms = {
  "darwin-arm64": {
    architecture: "arm64",
    versions: sharedVersions,
    native: /\.(dylib|so|node)$/,
    requiredNative: [
      "postgres/bin/initdb",
      "postgres/bin/postgres",
      "postgres/bin/pg_ctl",
      "postgres/bin/pg_isready",
      "postgres/bin/psql",
      "postgres/lib/pg_trgm.dylib",
      "postgres/lib/vector.dylib",
      "postgres/lib/libpq.5.dylib",
      "postgres/share/extension/pg_trgm.control",
      "postgres/share/extension/vector.control",
      "valkey/bin/valkey-server",
      "valkey/bin/valkey-cli",
      "graph-search/bin/hey-hey-graph-search",
      "graph-search/lib/libonnxruntime.1.31.0.dylib",
    ],
  },
  "win32-x64": {
    architecture: "x64",
    // Valkey has no native Windows port. The same Valkey source runs on the
    // MSYS2 POSIX layer, whose DLL ships beside the Valkey executables.
    versions: { ...sharedVersions, msys2Runtime: "3.6.12-1" },
    native: /\.(dll|exe|node)$/,
    requiredNative: [
      "postgres/bin/initdb.exe",
      "postgres/bin/postgres.exe",
      "postgres/bin/pg_ctl.exe",
      "postgres/bin/pg_isready.exe",
      "postgres/bin/psql.exe",
      "postgres/bin/libpq.dll",
      "postgres/lib/pg_trgm.dll",
      "postgres/lib/vector.dll",
      "postgres/share/extension/pg_trgm.control",
      "postgres/share/extension/vector.control",
      "valkey/bin/valkey-server.exe",
      "valkey/bin/valkey-cli.exe",
      "valkey/bin/msys-2.0.dll",
      "graph-search/bin/hey-hey-graph-search.exe",
      "graph-search/bin/onnxruntime.dll",
    ],
  },
};
const platform = `${process.platform}-${process.arch}`;

function target() {
  const definition = platforms[platform];
  if (!definition) {
    fail("UNSUPPORTED_PLATFORM", `no desktop runtime for ${platform}`);
  }
  return definition;
}

const model = {
  name: "snowflake-arctic-embed-s",
  repository: "Snowflake/snowflake-arctic-embed-s",
  revision: "e596f507467533e48a2e17c007f0e1dacc837b33",
  dimension: 384,
  files: [
    {
      name: "model_quantized.onnx",
      sourcePath: "onnx/model_quantized.onnx",
      sha256:
        "f93ff225320628d2e88baf2a395cae791b0e3b27edf5c70bf7b312a4d3260c14",
    },
    {
      name: "tokenizer.json",
      sourcePath: "tokenizer.json",
      sha256:
        "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854",
    },
  ],
};
const shaPattern = /^[a-f0-9]{64}$/;

function fail(code, detail) {
  throw Object.assign(new Error(`${code}: ${detail}`), { code });
}

async function inspect(path, label) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") {
      fail("MISSING_ARTIFACT", label);
    }
    throw error;
  }
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

const machOMagics = [
  0xcafebabe, 0xcafebabf, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe,
];
const peMachines = { 0x8664: "x64", 0xaa64: "arm64", 0x014c: "x86" };

async function readAt(file, length, position) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** Returns "arm64" for thin arm64 Mach-O, the PE machine for PE, else null. */
async function binaryArchitecture(path) {
  const file = await open(path, "r");
  try {
    const header = await readAt(file, 64, 0);
    if (header.length < 8) {
      return { format: null };
    }
    if (machOMagics.includes(header.readUInt32BE(0))) {
      const arm64 =
        header.readUInt32LE(0) === 0xfeedfacf &&
        header.readUInt32LE(4) === 0x0100000c;
      return { format: "mach-o", architecture: arm64 ? "arm64" : "other" };
    }
    if (header.length === 64 && header.toString("latin1", 0, 2) === "MZ") {
      const pe = await readAt(file, 6, header.readUInt32LE(0x3c));
      if (pe.length === 6 && pe.toString("latin1", 0, 4) === "PE\0\0") {
        const machine = peMachines[pe.readUInt16LE(4)] ?? "other";
        return { format: "pe", architecture: machine };
      }
    }
    if (header.readUInt32BE(0) === 0x0061736d) {
      return { format: "wasm" };
    }
    return { format: null };
  } finally {
    await file.close();
  }
}

async function architecture(path, required, allowWasm) {
  const expected = target();
  const format = expected.architecture === "arm64" ? "mach-o" : "pe";
  const found = await binaryArchitecture(path);
  if (found.format === format && found.architecture === expected.architecture) {
    return expected.architecture;
  }
  if (allowWasm && found.format === "wasm") {
    return null;
  }
  if (required || found.format === "mach-o" || found.format === "pe") {
    fail(
      "WRONG_ARCHITECTURE",
      `${path} must be a ${expected.architecture} ${format === "pe" ? "PE" : "thin Mach-O"} file`,
    );
  }
  return null;
}

async function inventory(root, roots) {
  const paths = [];
  async function visit(relative) {
    const entries = await readdir(join(root, relative), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile()) {
        paths.push(path);
      } else {
        fail("INVALID_ARTIFACT", `${path} must be a regular file or directory`);
      }
    }
  }

  for (const relative of roots) {
    if (!(await inspect(join(root, relative), relative)).isDirectory()) {
      fail("INVALID_ARTIFACT", `${relative} must be a directory`);
    }
    await visit(relative);
  }
  return paths.sort();
}

async function describe(root, relative) {
  const path = join(root, relative);
  const { native: nativeName } = target();
  const binary = /^(postgres|valkey|graph-search)\/bin\//.test(relative);
  const native = binary || nativeName.test(relative);
  const allowWasm = relative.startsWith("workers/") && relative.endsWith(".so");
  const arch = await architecture(path, native, allowWasm);
  // Windows has no execute bit; a PE header is what makes a file runnable.
  if (
    binary &&
    process.platform !== "win32" &&
    !((await inspect(path, relative)).mode & 0o111)
  ) {
    fail("ARTIFACT_NOT_EXECUTABLE", relative);
  }
  return { architecture: arch, sha256: await digest(path) };
}

function validateWorkers(workers, release) {
  if (
    Object.keys(workers ?? {})
      .sort()
      .join(",") !== "api,cli,ui"
  ) {
    fail("INVALID_MANIFEST", "expected API, UI and CLI worker slots");
  }
  for (const name of workerNames) {
    const worker = workers[name];
    if (release === null && worker === null) {
      continue;
    }
    if (
      !worker ||
      worker.release !== release ||
      typeof worker.entrypoint !== "string" ||
      !worker.entrypoint.startsWith(`workers/${name}/`)
    ) {
      fail(
        "WORKER_RELEASE_MISMATCH",
        `${name} must supply an entrypoint for release ${release}`,
      );
    }
  }
}

async function collect(root, workers, release, expected) {
  validateWorkers(workers, release);
  const workerRoots =
    release === null ? [] : workerNames.map((name) => `workers/${name}`);
  const paths = await inventory(root, [...nativeRoots, ...workerRoots]);
  const pathSet = new Set(paths);
  for (const path of [
    ...target().requiredNative,
    ...workerNames.flatMap((name) => workers[name]?.entrypoint ?? []),
    ...Object.keys(expected ?? {}),
  ]) {
    if (!pathSet.has(path)) {
      fail("MISSING_ARTIFACT", path);
    }
  }
  const artifacts = {};
  const batchSize = 32;
  for (let i = 0; i < paths.length; i += batchSize) {
    const batch = paths.slice(i, i + batchSize);
    const descriptions = await Promise.all(
      batch.map((path) => describe(root, path)),
    );
    for (const [index, path] of batch.entries()) {
      const artifact = descriptions[index];
      if (expected && !expected[path]) {
        fail("UNDECLARED_ARTIFACT", path);
      }
      if (
        expected &&
        (expected[path].sha256 !== artifact.sha256 ||
          expected[path].architecture !== artifact.architecture)
      ) {
        fail("ARTIFACT_MISMATCH", `${path} differs from the manifest`);
      }
      artifacts[path] = artifact;
    }
  }
  return artifacts;
}

async function readJson(path) {
  if (!(await inspect(path, path)).isFile()) {
    fail("INVALID_MANIFEST", `${path} must be a regular file`);
  }
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      fail("INVALID_MANIFEST", `${path}: ${error.message}`);
    }
    throw error;
  }
}

async function writeManifest(root, manifest) {
  const target = join(root, manifestName);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
  });
  await rename(temp, target);
}

async function readManifest(root) {
  const { architecture: expectedArchitecture, versions } = target();
  const manifest = await readJson(join(root, manifestName));
  if (manifest?.schemaVersion === 1 && manifest.platform !== platform) {
    fail(
      "RUNTIME_PLATFORM_MISMATCH",
      `expected a ${platform} runtime, got ${String(manifest.platform)}`,
    );
  }
  if (
    manifest?.schemaVersion !== 1 ||
    !manifest.artifacts ||
    Object.getPrototypeOf(manifest.artifacts) !== Object.prototype ||
    !shaPattern.test(manifest.components?.graphSearch?.cargoLockSha256) ||
    (manifest.release !== null &&
      (typeof manifest.release !== "string" || !manifest.release.trim()))
  ) {
    fail(
      "INVALID_MANIFEST",
      `expected a version 1 ${platform} runtime manifest`,
    );
  }
  if (
    !isDeepStrictEqual(manifest.model, model) ||
    Object.entries(versions).some(
      ([name, version]) => manifest.components[name] !== version,
    )
  ) {
    fail(
      "RUNTIME_PIN_MISMATCH",
      "the component versions or model pin differ from this runtime",
    );
  }
  for (const [path, record] of Object.entries(manifest.artifacts)) {
    if (
      !shaPattern.test(record?.sha256) ||
      ![null, expectedArchitecture].includes(record.architecture)
    ) {
      fail("INVALID_MANIFEST", `${path} has invalid artifact metadata`);
    }
  }
  return manifest;
}

/**
 * @param {string} root
 * @param {string | null} [release]
 */
export async function verifyRuntime(root, release = null) {
  const manifest = await readManifest(root);
  if (manifest.release !== release) {
    fail(
      "RUNTIME_RELEASE_MISMATCH",
      `expected ${release ?? "staging"}, got ${manifest.release ?? "staging"}`,
    );
  }
  await collect(root, manifest.workers, release, manifest.artifacts);
  return manifest;
}

export async function verifyModel(directory) {
  for (const file of model.files) {
    const path = join(directory, file.name);
    const stat = await inspect(path, file.name);
    if (!stat.isFile() || (await digest(path)) !== file.sha256) {
      fail(
        "MODEL_MISMATCH",
        `${file.name} differs from pinned revision ${model.revision}`,
      );
    }
  }
}

async function main([command, root, arg, descriptor]) {
  if (
    !root ||
    !(
      (command === "stage" && arg) ||
      (command === "finalize" && arg && descriptor) ||
      command === "verify"
    )
  ) {
    throw new Error(
      "Usage: manifest.mjs stage ROOT REPO | finalize ROOT RELEASE WORKERS_JSON | verify ROOT [RELEASE]",
    );
  }
  if (command === "verify") {
    await verifyRuntime(root, arg);
    return;
  }

  if (command === "stage") {
    const { versions } = target();
    const workers = Object.fromEntries(workerNames.map((name) => [name, null]));
    const artifacts = await collect(root, workers, null);
    const cargoLockSha256 = await digest(
      join(arg, "apps/graph-search/Cargo.lock"),
    );
    await writeManifest(root, {
      schemaVersion: 1,
      platform,
      release: null,
      components: { ...versions, graphSearch: { cargoLockSha256 } },
      workers,
      model,
      artifacts,
    });
    return;
  }

  if (!arg.trim()) {
    fail("INVALID_MANIFEST", "finalization requires a nonempty release");
  }
  const staged = await readManifest(root);
  if (staged.release !== null) {
    fail("INVALID_MANIFEST", "finalization requires a staging manifest");
  }
  const workers = await readJson(descriptor);
  const artifacts = await collect(root, workers, arg);
  for (const [path, before] of Object.entries(staged.artifacts)) {
    const after = artifacts[path];
    if (!after) {
      fail("MISSING_ARTIFACT", path);
    }
    // Packaging verifies the staged bytes before signing. Only native files
    // (Mach-O code signatures, PE Authenticode) can get new bytes from signing.
    if (
      before.architecture !== after.architecture ||
      (before.architecture === null && before.sha256 !== after.sha256)
    ) {
      fail("ARTIFACT_MISMATCH", `${path} differs from the staging manifest`);
    }
  }
  for (const path of Object.keys(artifacts)) {
    if (
      !path.startsWith("workers/") &&
      !Object.hasOwn(staged.artifacts, path)
    ) {
      fail("UNDECLARED_ARTIFACT", path);
    }
  }
  await writeManifest(root, { ...staged, release: arg, workers, artifacts });
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
