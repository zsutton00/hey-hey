import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID, sign } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { verifyModel, verifyRuntime } from "./manifest.mjs";

const exec = promisify(execFile);
const runManifest = fileURLToPath(new URL("./manifest.mjs", import.meta.url));
const fixtures = new URL(
  "../../apps/graph-search/tests/fixtures/",
  import.meta.url,
);
const loopback = "127.0.0.1";
const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
// Relocation must survive spaces and non-ASCII user and folder names.
const relocatedName = "Relocated Hey Hey Runtime — Zoë 東京";
const onnxRuntime = windows
  ? "graph-search/bin/onnxruntime.dll"
  : "graph-search/lib/libonnxruntime.1.31.0.dylib";

/** A header for the other architecture of this platform's binary format. */
function foreignBinary() {
  if (!windows) {
    return Buffer.from("cffaedfe07000001", "hex");
  }
  const pe = Buffer.alloc(0x86);
  pe.write("MZ", 0, "latin1");
  pe.writeUInt32LE(0x80, 0x3c);
  pe.write("PE\0\0", 0x80, "latin1");
  pe.writeUInt16LE(0xaa64, 0x84);
  return pe;
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, loopback, resolve);
  });
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until(label, check, process) {
  const deadline = Date.now() + 30_000;
  let cause = "no successful response";
  while (Date.now() < deadline) {
    if (process.exitCode !== null || process.signalCode !== null) {
      throw new Error(
        `${label}: process exited (${process.exitCode ?? process.signalCode})`,
      );
    }
    try {
      const result = await check();
      if (result) {
        return result;
      }
    } catch (error) {
      cause = error.message;
    }
    await delay(200);
  }
  throw new Error(`${label}: ${cause}`);
}

function start(binary, args, options, log, stdin = "ignore") {
  const fd = openSync(log, "w");
  try {
    const child = spawn(binary, args, {
      ...options,
      stdio: [stdin, fd, fd],
    });
    child.on("error", (error) => console.error(`${binary}: ${error.message}`));
    child.stdin?.on("error", (error) =>
      console.error(`${binary} stdin: ${error.message}`),
    );
    return child;
  } finally {
    closeSync(fd);
  }
}

async function stop(process) {
  if (
    !process?.pid ||
    process.exitCode !== null ||
    process.signalCode !== null
  ) {
    return;
  }
  const closed = new Promise((resolve) => process.once("exit", resolve));
  process.kill("SIGTERM");
  await Promise.race([closed, delay(5000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) {
    process.kill("SIGKILL");
    await closed;
  }
}

/** Stops graph/search with its stop message, as the desktop app does: closing its stdin. */
async function stopGraph(process) {
  if (
    !process?.pid ||
    process.exitCode !== null ||
    process.signalCode !== null
  ) {
    return;
  }
  const closed = new Promise((resolve) => process.once("exit", resolve));
  process.stdin.end();
  await Promise.race([closed, delay(10000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) {
    await stop(process);
    throw new Error(
      "graph/search did not exit after its standard input closed",
    );
  }
  if (process.exitCode !== 0) {
    throw new Error(
      `graph/search stopped with ${process.signalCode ?? `exit code ${process.exitCode}`}`,
    );
  }
}

/** Stops Valkey with its own SHUTDOWN command, as the desktop app does. */
async function stopValkey(process, cli, port, options) {
  if (
    !process?.pid ||
    process.exitCode !== null ||
    process.signalCode !== null
  ) {
    return;
  }
  const closed = new Promise((resolve) => process.once("exit", resolve));
  try {
    await exec(
      cli,
      ["-h", loopback, "-p", port, "SHUTDOWN", "NOSAVE"],
      options,
    );
  } catch (error) {
    // The connection closes as the server exits, so the client may report it.
    console.error(`valkey-cli SHUTDOWN: ${error.message}`);
  }
  await Promise.race([closed, delay(5000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) {
    await stop(process);
    throw new Error("Valkey did not exit after SHUTDOWN NOSAVE");
  }
}

async function closeServer(server) {
  if (!server.listening) {
    return;
  }
  server.closeAllConnections();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

/**
 * True only when `pg_ctl status` exits 3, its "no server running" code. Any
 * other failure (exit code, spawn error, timeout) is rethrown: a server may
 * still be running.
 */
async function noPostgresRunning(status) {
  try {
    await status();
    return false;
  } catch (error) {
    if (error.code === 3) {
      return true;
    }
    throw error;
  }
}

/**
 * Runs every cleanup step even when an earlier one fails, then rethrows the
 * run's failure, or an AggregateError when there was more than one.
 */
async function cleanUp(failures, steps) {
  const errors = [...failures];
  for (const [label, step] of steps) {
    try {
      await step();
    } catch (error) {
      console.error(`${label}: ${error.message}`);
      errors.push(error);
    }
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} smoke steps failed`);
  }
}

async function verifyRejections(root, temporary) {
  const path = join(root, `valkey/bin/valkey-server${exe}`);
  const saved = join(temporary, "valkey-saved");
  await rename(path, saved);
  try {
    await assert.rejects(verifyRuntime(root), { code: "MISSING_ARTIFACT" });
    await writeFile(path, foreignBinary(), { mode: 0o755 });
    await assert.rejects(verifyRuntime(root), { code: "WRONG_ARCHITECTURE" });
    await cp(saved, path);
    await appendFile(path, "changed");
    await assert.rejects(verifyRuntime(root), { code: "ARTIFACT_MISMATCH" });
  } finally {
    await rename(saved, path);
  }
}

/** Signs a native library the way packaging will, changing its bytes. */
async function resign(path) {
  if (!windows) {
    await exec("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      "--identifier",
      "com.heyhey.runtime-smoke",
      path,
    ]);
    return;
  }
  // An Authenticode signature from a throwaway certificate. The chain is
  // untrusted, which does not matter: only the changed bytes are checked.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Hey Hey runtime smoke' -CertStoreLocation Cert:\\CurrentUser\\My",
    "try { Set-AuthenticodeSignature -LiteralPath $env:HEYHEY_SMOKE_SIGN_TARGET -Certificate $certificate | Out-Null } finally { Remove-Item -LiteralPath ('Cert:\\CurrentUser\\My\\' + $certificate.Thumbprint) }",
  ].join("; ");
  // Windows PowerShell started from PowerShell 7 inherits a module path that
  // keeps it from loading its own certificate drive.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name.toUpperCase() !== "PSMODULEPATH",
    ),
  );
  await exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { env: { ...env, HEYHEY_SMOKE_SIGN_TARGET: path } },
  );
}

async function verifyFinalization(root, temporary) {
  const descriptor = join(temporary, "workers.json");
  const workers = {};
  for (const name of ["api", "ui", "cli"]) {
    const entrypoint = `workers/${name}/index.js`;
    await mkdir(join(root, "workers", name), { recursive: true });
    await writeFile(join(root, entrypoint), "");
    workers[name] = { entrypoint, release: "smoke-release" };
  }
  await writeFile(descriptor, JSON.stringify(workers));
  const staged = await verifyRuntime(root);
  const finalize = () =>
    exec(process.execPath, [
      runManifest,
      "finalize",
      root,
      "smoke-release",
      descriptor,
    ]);
  const sql = join(root, "postgres/share/extension/vector--0.8.7.sql");
  const originalSql = await readFile(sql);
  try {
    await appendFile(sql, "\n-- Unexpected packaging change\n");
    await assert.rejects(
      finalize(),
      /ARTIFACT_MISMATCH: .*vector--0\.8\.7\.sql/,
    );
  } finally {
    await writeFile(sql, originalSql);
  }

  const extra = join(root, "postgres/share/extension/unexpected.sql");
  try {
    await writeFile(extra, "SELECT 1;\n", { flag: "wx" });
    await assert.rejects(finalize(), /UNDECLARED_ARTIFACT: .*unexpected\.sql/);
  } finally {
    await rm(extra);
  }

  const artifact = onnxRuntime;
  await verifyRuntime(root);
  await resign(join(root, artifact));
  await finalize();
  const packaged = await verifyRuntime(root, "smoke-release");
  assert.notEqual(
    packaged.artifacts[artifact].sha256,
    staged.artifacts[artifact].sha256,
  );
  await assert.rejects(verifyRuntime(root, "other-release"), {
    code: "RUNTIME_RELEASE_MISMATCH",
  });
}

async function smoke(staged, modelDirectory, temporary) {
  const root = join(temporary, relocatedName);
  await cp(staged, root, { recursive: true, preserveTimestamps: true });
  await verifyRuntime(root);
  await verifyModel(modelDirectory);
  await verifyRejections(root, temporary);

  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  // A system-only PATH proves the runtime needs nothing else installed.
  const env = windows
    ? {
        PATH: `${systemRoot}\\System32;${systemRoot}`,
        SystemRoot: systemRoot,
        TEMP: temporary,
        TMP: temporary,
        USERPROFILE: temporary,
      }
    : {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: temporary,
        TMPDIR: temporary,
        LANG: "C",
      };
  const serverOptions = { env, cwd: temporary };
  const adminPassword = randomBytes(24).toString("hex");
  const options = {
    env: { ...env, PGPASSWORD: adminPassword },
    cwd: temporary,
    timeout: 30_000,
  };
  const postgres = (bin) => join(root, "postgres/bin", bin + exe);
  const valkey = (bin) => join(root, "valkey/bin", `valkey-${bin}${exe}`);
  const pgPort = String(await freePort());
  const valkeyPort = String(await freePort());
  const graphPort = String(await freePort());
  const pgData = join(temporary, "pgdata");
  const org = randomUUID();
  const project = randomUUID();
  const task = randomUUID();
  const password = randomBytes(24).toString("hex");
  const marker =
    "A technical writeup on restoring corrupted satellite telemetry archives";
  const jwks = await readFile(new URL("jwks.json", fixtures));
  const signingKey = await readFile(new URL("signing.pem", fixtures));
  const tokenPayload = {
    sub: "runtime-smoke-user",
    exp: Math.floor(Date.now() / 1000) + 300,
    currentOrgId: org,
    orgMemberships: [{ orgId: org, role: "OWNER" }],
  };
  const jwt = [
    JSON.stringify({ alg: "RS256", kid: "test-key" }),
    JSON.stringify(tokenPayload),
  ]
    .map((value) => Buffer.from(value).toString("base64url"))
    .join(".");
  const authorization = `Bearer ${jwt}.${sign("RSA-SHA256", Buffer.from(jwt), signingKey).toString("base64url")}`;
  // Stand in for the private API's signing keys and project-authority endpoint.
  const api = createServer((request, response) => {
    if (request.url === "/auth/jwks") {
      response.end(jwks);
    } else if (
      request.url === `/organizations/${org}/projects/${project}` &&
      request.headers.authorization === authorization
    ) {
      response.end("{}");
    } else {
      response.writeHead(404).end();
    }
  });

  // Windows connects over loopback TCP with a password; macOS uses the
  // trusted local socket in the temporary directory.
  const pgHost = windows ? loopback : temporary;
  const pwfile = join(temporary, "admin-password");
  await writeFile(pwfile, adminPassword);
  let pgStarted = false;
  let pgProcess;
  let valkeyProcess;
  let graphProcess;
  const failures = [];
  try {
    const apiPort = await listen(api);
    await exec(
      postgres("initdb"),
      [
        "-D",
        pgData,
        "-U",
        "runtime_admin",
        "--pwfile",
        pwfile,
        "--locale=C",
        "--encoding=UTF8",
        "--auth-local=trust",
        "--auth-host=scram-sha-256",
        "--no-sync",
      ],
      options,
    );
    const pgReady = () =>
      exec(
        postgres("pg_isready"),
        ["-h", pgHost, "-p", pgPort, "-U", "runtime_admin", "-d", "postgres"],
        options,
      );
    if (windows) {
      // pg_ctl drops administrator rights before starting the server, which
      // postgres.exe requires; it also detaches the server from this process.
      // A failed start can still leave a server running, so cleanup checks.
      pgStarted = true;
      await exec(
        postgres("pg_ctl"),
        [
          "start",
          "-w",
          "-t",
          "30",
          "-D",
          pgData,
          "-l",
          join(temporary, "postgres.log"),
          "-o",
          `-h ${loopback} -p ${pgPort}`,
        ],
        options,
      );
      await pgReady();
    } else {
      pgProcess = start(
        postgres("postgres"),
        ["-D", pgData, "-h", loopback, "-p", pgPort, "-k", temporary],
        serverOptions,
        join(temporary, "postgres.log"),
      );
      pgStarted = true;
      await until(
        "PostgreSQL readiness",
        async () => {
          await pgReady();
          return true;
        },
        pgProcess,
      );
    }
    const pg = (database, sql) =>
      exec(
        postgres("psql"),
        [
          "-XAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-h",
          pgHost,
          "-p",
          pgPort,
          "-U",
          "runtime_admin",
          "-d",
          database,
          "-c",
          sql,
        ],
        options,
      );
    await pg(
      "postgres",
      `CREATE ROLE graph_search LOGIN PASSWORD '${password}'`,
    );
    await pg(
      "postgres",
      "CREATE DATABASE heyhey_graph_search OWNER graph_search",
    );
    await pg(
      "heyhey_graph_search",
      "CREATE EXTENSION vector VERSION '0.8.7'; CREATE EXTENSION pg_trgm",
    );
    const { stdout } = await pg(
      "heyhey_graph_search",
      "SELECT vector_dims('[1,2]'::vector), similarity('same', 'same')",
    );
    assert.equal(stdout.trim(), "2|1");

    valkeyProcess = start(
      valkey("server"),
      [
        "--bind",
        loopback,
        "--port",
        valkeyPort,
        "--save",
        "",
        "--appendonly",
        "no",
        "--dir",
        temporary,
      ],
      serverOptions,
      join(temporary, "valkey.log"),
    );
    const redis = async (...args) =>
      (
        await exec(
          valkey("cli"),
          ["-h", loopback, "-p", valkeyPort, ...args],
          options,
        )
      ).stdout.trim();
    await until(
      "Valkey PING",
      async () => (await redis("PING")) === "PONG",
      valkeyProcess,
    );

    const eventsPrefix = "runtime-smoke:";
    graphProcess = start(
      join(root, `graph-search/bin/hey-hey-graph-search${exe}`),
      [],
      {
        ...serverOptions,
        env: {
          ...env,
          GRAPH_SEARCH_BIND: `${loopback}:${graphPort}`,
          GRAPH_SEARCH_DATABASE_URL: `postgres://graph_search:${password}@${loopback}:${pgPort}/heyhey_graph_search`,
          GRAPH_SEARCH_JWKS_URL: `http://${loopback}:${apiPort}/auth/jwks`,
          GRAPH_SEARCH_GRAPH_AUDIENCE: "runtime-graph",
          GRAPH_SEARCH_SEARCH_AUDIENCE: "runtime-search",
          SEARCH_EMBEDDING_MODEL_DIR: modelDirectory,
          REDIS_URL: `redis://${loopback}:${valkeyPort}`,
          EVENTS_CHANNEL_PREFIX: eventsPrefix,
          GRAPH_SEARCH_STOP_ON_STDIN_CLOSE: "1",
        },
      },
      join(temporary, "graph-search.log"),
      "pipe",
    );
    const url = `http://${loopback}:${graphPort}`;
    const request = (path, body) =>
      fetch(url + path, {
        method: body ? "POST" : "GET",
        headers: { authorization, "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(2000),
      });
    await until(
      "Graph/search readiness",
      async () => (await request("/healthz")).ok,
      graphProcess,
    );
    assert(
      (await request(`/api/organizations/${org}/projects/${project}/topology`))
        .ok,
      "Graph topology",
    );
    assert.equal((await (await request("/health")).json()).status, "healthy");

    const now = new Date().toISOString();
    const type = "task.created";
    const event = JSON.stringify({
      event: {
        id: randomUUID(),
        type,
        aggregateId: task,
        payload: {
          payloadType: type,
          organizationId: org,
          projectId: project,
          timestamp: now,
          task: {
            id: task,
            name: "Recovering satellite telemetry",
            description: "",
            type: "STANDARD",
            status: "ACTIVE",
            priority: "HIGH",
            organizationId: org,
            projectId: project,
            createdAt: now,
            updatedAt: now,
            sections: [
              { key: "description", order: 1, materializedMarkdown: marker },
            ],
          },
        },
      },
    });
    await until(
      "Semantic retrieval of the indexed task",
      async () => {
        const response = await request(
          `/orgs/${org}/projects/${project}/embeddings/search`,
          {
            query: "How can I recover archived satellite data?",
            search_type: "semantic",
            similarity_threshold: 0,
          },
        );
        assert(
          response.ok,
          `Search HTTP ${response.status}: ${await response.clone().text()}`,
        );
        const { data } = await response.json();
        if (data.some((hit) => hit.metadata.id === task)) {
          return true;
        }
        // Readiness can precede the Redis subscriptions. Repeat the same event
        // while waiting for the asynchronous projection to become searchable.
        await redis("PUBLISH", eventsPrefix + type, event);
        return false;
      },
      graphProcess,
    );

    await exec(postgres("pg_ctl"), ["-D", pgData, "status"], options);
  } catch (error) {
    failures.push(error);
  }

  let pgMayBeRunning = pgStarted;
  const probePostgres = async () => {
    if (!windows || !pgStarted) {
      return;
    }
    // A failed probe leaves pgMayBeRunning set, so the stop still runs.
    const status = () =>
      exec(postgres("pg_ctl"), ["-D", pgData, "status"], options);
    if (await noPostgresRunning(status)) {
      pgMayBeRunning = false;
    }
  };
  const stopPostgres = async () => {
    if (!pgMayBeRunning) {
      return;
    }
    if (
      !windows &&
      (pgProcess.exitCode !== null || pgProcess.signalCode !== null)
    ) {
      // A server that already crashed has nothing to stop.
      return;
    }
    try {
      await exec(
        postgres("pg_ctl"),
        ["-D", pgData, "-w", "-m", "fast", "stop"],
        options,
      );
    } catch (error) {
      await stop(pgProcess);
      throw error;
    }
  };
  // Each step runs even if another fails; unstarted services are skipped.
  await cleanUp(failures, [
    ["graph/search stop", () => stopGraph(graphProcess)],
    [
      "Valkey SHUTDOWN",
      () => stopValkey(valkeyProcess, valkey("cli"), valkeyPort, options),
    ],
    ["API fixture close", () => closeServer(api)],
    ["pg_ctl status", probePostgres],
    ["pg_ctl stop", stopPostgres],
  ]);
  await verifyFinalization(root, temporary);
}

const [stage, model] = process.argv.slice(2);
const platform = `${process.platform}-${process.arch}`;
if (!["darwin-arm64", "win32-x64"].includes(platform) || !stage || !model) {
  throw new Error(
    "Usage on Apple Silicon macOS or Windows x64: node smoke.mjs STAGED_RUNTIME MODEL_DIRECTORY",
  );
}
// macOS keeps the PostgreSQL socket path under its 103-byte limit. Windows
// puts the whole run under a folder whose name has spaces and non-ASCII text.
const temporary = windows
  ? await mkdtemp(join(tmpdir(), "Hey Hey smoke Zoë 東京 "))
  : await mkdtemp("/tmp/heyhey-smoke-");
try {
  await smoke(resolve(stage), resolve(model), temporary);
  await rm(temporary, { recursive: true });
  console.log(
    "Relocated runtime passed PostgreSQL, Valkey, graph topology, semantic indexing and manifest checks.",
  );
} catch (error) {
  console.error(error);
  console.error(`Smoke evidence retained at ${temporary}`);
  process.exitCode = 1;
}
