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
const platform = "darwin-arm64";
const workerNames = ["api", "ui", "cli"];
const nativeRoots = ["postgres", "valkey", "graph-search", "licenses"];
const requiredNative = [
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
];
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
const versions = {
  postgresql: "17.10",
  pgvector: "0.8.7",
  valkey: "7.2.16",
  onnxRuntime: "1.31.0",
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

async function architecture(path, required, allowWasm) {
  const file = await open(path, "r");
  const header = Buffer.alloc(8);
  let bytesRead;
  try {
    ({ bytesRead } = await file.read(header));
  } finally {
    await file.close();
  }

  if (
    bytesRead === 8 &&
    header.readUInt32LE(0) === 0xfeedfacf &&
    header.readUInt32LE(4) === 0x0100000c
  ) {
    return "arm64";
  }
  if (allowWasm && bytesRead === 8 && header.readUInt32BE(0) === 0x0061736d) {
    return null;
  }
  const magic = header.readUInt32BE(0);
  if (
    required ||
    [
      0xcafebabe, 0xcafebabf, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe,
    ].includes(magic)
  ) {
    fail("WRONG_ARCHITECTURE", `${path} must be a thin arm64 Mach-O file`);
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
  const executable = /^(postgres|valkey|graph-search)\/bin\//.test(relative);
  const native = executable || /\.(dylib|so|node)$/.test(relative);
  const allowWasm = relative.startsWith("workers/") && relative.endsWith(".so");
  const arch = await architecture(path, native, allowWasm);
  if (executable && !((await inspect(path, relative)).mode & 0o111)) {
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
    ...requiredNative,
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
  const manifest = await readJson(join(root, manifestName));
  if (
    manifest?.schemaVersion !== 1 ||
    manifest.platform !== platform ||
    !manifest.artifacts ||
    Object.getPrototypeOf(manifest.artifacts) !== Object.prototype ||
    !shaPattern.test(manifest.components?.graphSearch?.cargoLockSha256) ||
    (manifest.release !== null &&
      (typeof manifest.release !== "string" || !manifest.release.trim()))
  ) {
    fail(
      "INVALID_MANIFEST",
      "expected a version 1 darwin-arm64 runtime manifest",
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
      ![null, "arm64"].includes(record.architecture)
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
    // Packaging verifies the staged bytes before signing. Only Mach-O files
    // can get new bytes from signing.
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
