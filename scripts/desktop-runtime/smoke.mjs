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

function start(binary, args, options, log) {
  const fd = openSync(log, "w");
  try {
    const child = spawn(binary, args, {
      ...options,
      stdio: ["ignore", fd, fd],
    });
    child.on("error", (error) => console.error(`${binary}: ${error.message}`));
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

async function verifyRejections(root, temporary) {
  const path = join(root, "valkey/bin/valkey-server");
  const saved = join(temporary, "valkey-saved");
  await rename(path, saved);
  try {
    await assert.rejects(verifyRuntime(root), { code: "MISSING_ARTIFACT" });
    await writeFile(path, Buffer.from("cffaedfe07000001", "hex"), {
      mode: 0o755,
    });
    await assert.rejects(verifyRuntime(root), { code: "WRONG_ARCHITECTURE" });
    await cp(saved, path);
    await appendFile(path, "changed");
    await assert.rejects(verifyRuntime(root), { code: "ARTIFACT_MISMATCH" });
  } finally {
    await rename(saved, path);
  }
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

  const artifact = "graph-search/lib/libonnxruntime.1.31.0.dylib";
  await verifyRuntime(root);
  await exec("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "com.heyhey.runtime-smoke",
    join(root, artifact),
  ]);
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
  const root = join(temporary, "Relocated Hey Hey Runtime");
  await cp(staged, root, { recursive: true, preserveTimestamps: true });
  await verifyRuntime(root);
  await verifyModel(modelDirectory);
  await verifyRejections(root, temporary);

  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: temporary,
    TMPDIR: temporary,
    LANG: "C",
  };
  const serverOptions = { env, cwd: temporary };
  const options = { ...serverOptions, timeout: 30_000 };
  const postgres = (bin) => join(root, "postgres/bin", bin);
  const valkey = (bin) => join(root, "valkey/bin", `valkey-${bin}`);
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

  let pgProcess;
  let valkeyProcess;
  let graphProcess;
  try {
    const apiPort = await listen(api);
    await exec(
      postgres("initdb"),
      [
        "-D",
        pgData,
        "-U",
        "runtime_admin",
        "--locale=C",
        "--encoding=UTF8",
        "--auth-local=trust",
        "--auth-host=scram-sha-256",
        "--no-sync",
      ],
      options,
    );
    pgProcess = start(
      postgres("postgres"),
      ["-D", pgData, "-h", loopback, "-p", pgPort, "-k", temporary],
      serverOptions,
      join(temporary, "postgres.log"),
    );
    await until(
      "PostgreSQL readiness",
      async () => {
        await exec(
          postgres("pg_isready"),
          [
            "-h",
            temporary,
            "-p",
            pgPort,
            "-U",
            "runtime_admin",
            "-d",
            "postgres",
          ],
          options,
        );
        return true;
      },
      pgProcess,
    );
    const pg = (database, sql) =>
      exec(
        postgres("psql"),
        [
          "-XAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-h",
          temporary,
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
      join(root, "graph-search/bin/hey-hey-graph-search"),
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
        },
      },
      join(temporary, "graph-search.log"),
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
  } finally {
    await stop(graphProcess);
    await stop(valkeyProcess);
    api.closeAllConnections();
    api.close();
    if (pgProcess?.exitCode === null && pgProcess.signalCode === null) {
      try {
        await exec(
          postgres("pg_ctl"),
          ["-D", pgData, "-w", "-m", "fast", "stop"],
          options,
        );
      } catch (error) {
        console.error(`pg_ctl shutdown: ${error.message}`);
        await stop(pgProcess);
        throw error;
      }
    }
  }
  await verifyFinalization(root, temporary);
}

const [stage, model] = process.argv.slice(2);
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  !stage ||
  !model
) {
  throw new Error(
    "Usage on Apple Silicon macOS: node smoke.mjs STAGED_RUNTIME MODEL_DIRECTORY",
  );
}
const temporary = await mkdtemp("/tmp/heyhey-smoke-");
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
