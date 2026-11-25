import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { migrateWorkspace } from "./migrations.mjs";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const migrationPath = "apps/api/db/flyway";
const canonical = join(repo, migrationPath);

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startPostgres(t) {
  const bin = process.env.HEYHEY_TEST_POSTGRES_BIN;
  assert.ok(
    bin,
    "Set HEYHEY_TEST_POSTGRES_BIN to a PostgreSQL 17 bin directory with pgvector installed",
  );
  const root = await mkdtemp(join(tmpdir(), "heyhey-desktop-sql-"));
  const data = join(root, "data");
  let started = false;
  t.after(async () => {
    if (started) {
      await exec(join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"]);
    }
    await rm(root, { recursive: true, force: true });
  });

  const port = await unusedPort();
  await exec(join(bin, "initdb"), [
    "-D",
    data,
    "-U",
    "desktop_test",
    "-A",
    "trust",
    "--no-locale",
  ]);
  await exec(join(bin, "pg_ctl"), [
    "-D",
    data,
    "-l",
    join(root, "postgres.log"),
    "-w",
    "start",
    "-o",
    `-h 127.0.0.1 -p ${port} -k ''`,
  ]);
  started = true;

  const url = (database) =>
    `postgresql://desktop_test@127.0.0.1:${port}/${database}`;
  const databases = ["desktop", "flyway", "upgrade", "synthetic", "untracked"];
  const client = new pg.Client({ connectionString: url("postgres") });
  try {
    await client.connect();
    for (const database of databases) {
      await client.query(`CREATE DATABASE ${database}`);
    }
  } finally {
    await client.end();
  }
  return { root, url };
}

async function connect(t, connectionString) {
  const client = new pg.Client({ connectionString });
  t.after(() => client.end());
  await client.connect();
  return client;
}

async function history(client) {
  const { rows } = await client.query(`
    SELECT name, timestamp FROM heyhey_desktop_migrations.applied ORDER BY name
  `);
  return rows;
}

test("desktop PostgreSQL migrations", async (t) => {
  const { root, url } = await startPostgres(t);
  const run = (database, migrationsDirectory = canonical) =>
    migrateWorkspace({ connectionString: url(database), migrationsDirectory });

  const dump = (database) =>
    exec(
      process.env.HEYHEY_TEST_PG_DUMP ?? "pg_dump",
      [
        "--schema-only",
        "--no-owner",
        "--no-privileges",
        "--exclude-schema=heyhey_desktop_migrations",
        "--exclude-table=public.flyway_schema_history",
        url(database),
      ],
      { maxBuffer: 4 * 1024 * 1024 },
    ).then(({ stdout }) => stdout.replace(/^\\(?:un)?restrict .*\n/gm, ""));

  await t.test(
    "canonical bootstrap with pgvector matches the hosted schema, including concurrent startup and rerun",
    async (t) => {
      const desktop = await connect(t, url("desktop"));
      await desktop.query("CREATE EXTENSION vector");
      const flyway = await connect(t, url("flyway"));
      await flyway.query("CREATE EXTENSION vector");

      const [first, second] = await Promise.all([
        run("desktop"),
        run("desktop"),
      ]);
      assert.ok(Math.max(first.applied.length, second.applied.length) > 400);
      assert.equal(Math.min(first.applied.length, second.applied.length), 0);

      await exec(
        process.env.HEYHEY_TEST_FLYWAY ?? "flyway",
        [
          `-url=jdbc:${url("flyway").replace("desktop_test@", "")}`,
          "-user=desktop_test",
          `-configFiles=${join(repo, "apps/api/flyway.conf")}`,
          `-locations=filesystem:${canonical}`,
          "migrate",
        ],
        { maxBuffer: 4 * 1024 * 1024 },
      );

      assert.equal(await dump("desktop"), await dump("flyway"));

      const expected = await history(desktop);
      assert.equal(
        expected.length,
        Math.max(first.applied.length, second.applied.length),
      );
      assert.deepEqual((await run("desktop")).applied, []);
      assert.deepEqual(await history(desktop), expected);

      const { rows } = await desktop.query(
        "SELECT '[1,2]'::vector <-> '[1,2]'::vector AS distance",
      );
      assert.equal(rows[0].distance, 0);
    },
  );

  await t.test(
    "a populated prior release upgrades using the canonical data migrations",
    async (t) => {
      const archive = join(root, "prior-release.tar");
      execFileSync(
        "git",
        ["archive", "--output", archive, "v1.4.0", migrationPath],
        { cwd: repo },
      );
      execFileSync("tar", ["-xf", archive, "-C", root]);
      const db = await connect(t, url("upgrade"));
      await db.query("CREATE EXTENSION vector");
      await run("upgrade", join(root, migrationPath));
      await db.query(`
      INSERT INTO organizations (id, name, slug, updated_at)
        VALUES ('org', 'Local workspace', 'local-workspace', now());
      INSERT INTO projects (id, name, description, organization_id, updated_at)
        VALUES ('workspace', 'Release planning', 'Existing project data', 'org', now());
      INSERT INTO work_item_type
      SELECT (jsonb_populate_record(NULL::work_item_type, to_jsonb(template) || '{
        "id": "custom-type",
        "type_key": "request",
        "project_id": "workspace",
        "lifecycle_status": "active",
        "name": "Request",
        "statuses": [
          {"name":"READY","label":"Ready for review","meaning":"NOT_STARTED"},
          {"name":"CLOSED","label":"Closed","meaning":"FINISHED","completionBehavior":"CANCELLED"}
        ]
      }')).*
      FROM work_item_type_template AS template WHERE template.type_key = 'STANDARD';
    `);

      const previous = await history(db);
      const { applied } = await run("upgrade");
      assert.ok(
        applied.some((script) =>
          script.endsWith("__give_statuses_one_meaning.sql"),
        ),
      );
      const { rows } = await db.query(`
      SELECT p.name, p.description, o.slug, w.statuses
      FROM projects p JOIN organizations o ON o.id = p.organization_id
      JOIN work_item_type w ON w.project_id = p.id WHERE w.id = 'custom-type'
    `);
      assert.deepEqual(rows, [
        {
          name: "Release planning",
          description: "Existing project data",
          slug: "local-workspace",
          statuses: [
            {
              name: "READY",
              meaning: { kind: "CUSTOM", text: "Ready for review" },
            },
            { name: "CLOSED", meaning: { kind: "CANCELLED" } },
          ],
        },
      ]);
      const updated = await history(db);
      const previousNames = new Set(previous.map(({ name }) => name));
      assert.deepEqual(
        updated.filter(({ name }) => previousNames.has(name)),
        previous,
      );
      assert.deepEqual((await run("upgrade")).applied, []);
      // pg_dump orders dependent objects by creation order, which can differ
      // when a prior release applies a late-arriving migration.
      const objects = async (database) =>
        (await dump(database)).split(/^--\n(?=-- Name:)/m).sort();
      assert.deepEqual(await objects("upgrade"), await objects("flyway"));
    },
  );

  await t.test(
    "refuses a populated schema without desktop history",
    async (t) => {
      const db = await connect(t, url("untracked"));
      await db.query(
        "CREATE EXTENSION vector; CREATE TABLE sample (id integer PRIMARY KEY)",
      );
      await assert.rejects(run("untracked"), {
        code: "MIGRATION_HISTORY_MISSING",
      });
      assert.deepEqual(await history(db), []);
    },
  );

  await t.test(
    "baseline selection, cleanup, late versions, validation, and failed transaction recovery",
    async (t) => {
      const directory = join(root, "synthetic");
      await cp(canonical, directory, {
        recursive: true,
        filter: (path) =>
          path === canonical ||
          /^beforeEachMigrate__.*\.sql$/.test(path.split("/").at(-1)),
      });
      const scripts = {
        "B1__older_baseline.sql": "SELECT 1 / 0;",
        "B2__latest_baseline.sql":
          "CREATE TABLE sample (id integer PRIMARY KEY);",
        "V2_0__included_in_baseline.sql": "SELECT 1 / 0;",
        "V2.2__earlier.sql": "INSERT INTO sample VALUES (22);",
        "V2.10__later.sql": `
        CREATE FUNCTION pg_temp.diagram_semantics_guidance() RETURNS int LANGUAGE sql AS 'SELECT 1';
        INSERT INTO sample VALUES (210);
      `,
        "V3__uses_clean_session.sql": `
        CREATE FUNCTION pg_temp.diagram_semantics_guidance() RETURNS int LANGUAGE sql AS 'SELECT 2';
        INSERT INTO sample VALUES (30);
      `,
      };
      for (const [filename, sql] of Object.entries(scripts)) {
        await writeFile(join(directory, filename), sql);
      }

      assert.deepEqual((await run("synthetic", directory)).applied, [
        "B2__latest_baseline.sql",
        "V2.2__earlier.sql",
        "V2.10__later.sql",
        "V3__uses_clean_session.sql",
      ]);
      await writeFile(
        join(directory, "B4__newer_baseline.sql"),
        "SELECT 1 / 0;",
      );
      await writeFile(
        join(directory, "V2.4__late_arrival.sql"),
        `INSERT INTO sample
         SELECT 24 FROM flyway_schema_history
         WHERE version = '2.2' AND success AND installed_on <= LOCALTIMESTAMP;`,
      );
      assert.deepEqual((await run("synthetic", directory)).applied, [
        "V2.4__late_arrival.sql",
      ]);

      const db = await connect(t, url("synthetic"));
      const previous = await history(db);
      const failing = join(directory, "V5__retry.sql");
      await writeFile(
        failing,
        `
        INSERT INTO sample VALUES (50);
        CREATE TABLE dependent (
          sample_id integer REFERENCES sample(id) DEFERRABLE INITIALLY DEFERRED
        );
        INSERT INTO dependent VALUES (999);
      `,
      );
      await assert.rejects(
        run("synthetic", directory),
        /committing desktop migrations through V5__retry\.sql.*23503/,
      );
      assert.deepEqual(await history(db), previous);
      assert.deepEqual(
        (await db.query("SELECT id FROM sample ORDER BY id")).rows.map(
          ({ id }) => id,
        ),
        [22, 24, 30, 210],
      );

      await writeFile(failing, "INSERT INTO sample VALUES (50);");
      assert.deepEqual((await run("synthetic", directory)).applied, [
        "V5__retry.sql",
      ]);
      const applied = await history(db);
      await appendFile(failing, "\n-- modified after applying");
      await writeFile(
        join(directory, "V6__must_wait.sql"),
        "INSERT INTO sample VALUES (60);",
      );
      await assert.rejects(run("synthetic", directory), {
        code: "MIGRATION_CHECKSUM_MISMATCH",
      });
      assert.deepEqual(await history(db), applied);
      assert.deepEqual(
        (await db.query("SELECT id FROM sample ORDER BY id")).rows.map(
          ({ id }) => id,
        ),
        [22, 24, 30, 50, 210],
      );
    },
  );
});
