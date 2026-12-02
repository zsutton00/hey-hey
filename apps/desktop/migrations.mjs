import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Migrator } from "kysely/migration";
import pg from "pg";

const migrationSchema = "heyhey_desktop_migrations";
const migrationTable = "applied";

class MigrationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MigrationError";
    this.code = code;
  }
}

function safeFailure(error, phase) {
  if (error instanceof MigrationError) {
    return error;
  }

  const code = /^[A-Z0-9_]+$/.test(error?.code ?? "")
    ? error.code
    : "UNEXPECTED";
  const position = /^\d+$/.test(error?.position ?? "")
    ? ` at SQL position ${error.position}`
    : "";
  return new MigrationError(
    "DESKTOP_MIGRATION_FAILED",
    `${phase} failed (${code})${position}`,
  );
}

function versionParts(version) {
  const parts = version.split(/[._]/).map(BigInt);
  while (parts.length > 1 && parts.at(-1) === 0n) {
    parts.pop();
  }

  return parts;
}

function compareVersions(left, right) {
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const a = left[i] ?? 0n;
    const b = right[i] ?? 0n;
    if (a !== b) {
      return a < b ? -1 : 1;
    }
  }

  return 0;
}

async function loadScripts(directory) {
  const baselines = new Map();
  const versions = new Map();
  const callbacks = [];
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  for (const { name: filename, parentPath } of files) {
    if (!/\.sql(?:\.conf)?$/i.test(filename)) {
      continue;
    }

    const migration = /^([BV])(\d+(?:[._]\d+)*)__([^/]+)\.sql$/.exec(filename);
    const callback = /^beforeEachMigrate(?:__[^/]+)?\.sql$/.test(filename);
    if (!migration && !callback) {
      throw new MigrationError(
        "UNSUPPORTED_MIGRATION",
        `Unsupported migration file ${filename}`,
      );
    }

    const source = await readFile(join(parentPath, filename), "utf8").catch(
      (error) => {
        throw safeFailure(error, `Reading ${filename}`);
      },
    );
    const sql = source.replace(/^\uFEFF/, "");
    if (callback) {
      callbacks.push({ filename, sql });
      continue;
    }

    const [, prefix, version, description] = migration;
    const parts = versionParts(version);
    const scripts = prefix === "B" ? baselines : versions;
    const key = parts.join(".");
    if (scripts.has(key)) {
      throw new MigrationError(
        "DUPLICATE_MIGRATION",
        `${filename} duplicates ${scripts.get(key).filename}`,
      );
    }

    // Kysely sorts migration names lexically. Encode each numeric part by
    // digit count first, and sort a version before any of its subversions.
    const sortKey = parts
      .map((part) => {
        const digits = String(part);
        return String(digits.length).padStart(3, "0") + digits;
      })
      .join(".");
    const checksum = createHash("sha256").update(sql).digest("hex");
    scripts.set(key, {
      filename,
      sql,
      parts,
      name: `${prefix}${sortKey}!${filename}#${checksum}`,
    });
  }

  if (baselines.size === 0) {
    throw new MigrationError(
      "MISSING_BASELINE",
      "The desktop release contains no SQL baseline",
    );
  }

  return { baselines, versions, callbacks };
}

async function selectBaseline(db, { baselines, versions }) {
  // The provider runs under Kysely's advisory lock. Its read uses a second
  // pooled connection since the migrator holds the transaction connection.
  const history = await db
    .withSchema(migrationSchema)
    .selectFrom(migrationTable)
    .select("name")
    .execute();

  if (history.length > 0) {
    const scripts = new Map(
      [...baselines.values(), ...versions.values()].map((script) => [
        script.name.split("#")[0],
        script,
      ]),
    );
    let baseline;
    for (const { name } of history) {
      const script = scripts.get(name.split("#")[0]);
      if (!script) {
        throw new MigrationError(
          "INVALID_MIGRATION_HISTORY",
          `Release SQL is missing for ${scriptFilename(name)}`,
        );
      }

      if (script.name !== name) {
        throw new MigrationError(
          "MIGRATION_CHECKSUM_MISMATCH",
          `${script.filename} changed after it was applied`,
        );
      }

      if (name.startsWith("B")) {
        baseline = script;
      }
    }

    if (!baseline) {
      throw new MigrationError(
        "INVALID_MIGRATION_HISTORY",
        "The desktop database has no recorded baseline",
      );
    }

    return baseline;
  }

  const {
    rows: [{ has_objects: hasObjects }],
  } = await sql`
    SELECT EXISTS (
      SELECT FROM pg_depend AS dependency
      WHERE refclassid = 'pg_namespace'::regclass
        AND refobjid = 'public'::regnamespace
        AND classid <> 'pg_extension'::regclass
        AND NOT EXISTS (
          SELECT FROM pg_depend AS membership
          WHERE membership.classid = dependency.classid
            AND membership.objid = dependency.objid
            AND membership.refclassid = 'pg_extension'::regclass
            AND membership.deptype = 'e'
        )
    ) AS has_objects
  `.execute(db);

  if (hasObjects) {
    throw new MigrationError(
      "MIGRATION_HISTORY_MISSING",
      "The desktop database contains application objects but has no desktop migration history",
    );
  }

  return [...baselines.values()].sort((a, b) =>
    compareVersions(b.parts, a.parts),
  )[0];
}

function scriptFilename(name) {
  return name.slice(name.indexOf("!") + 1).split("#")[0];
}

async function executeScript(db, script, phase) {
  try {
    await sql.raw(script.sql).execute(db);
  } catch (error) {
    throw safeFailure(error, phase);
  }
}

/**
 * Prepare a desktop-owned PostgreSQL database from the release's canonical SQL.
 * Resolves after all required history and schema changes have committed.
 * Rejects with a safe, diagnosable error for the supervisor's startup log.
 */
export async function migrateWorkspace({
  connectionString,
  migrationsDirectory,
}) {
  if (!connectionString?.trim() || !migrationsDirectory) {
    throw new MigrationError(
      "MIGRATION_OPTIONS_MISSING",
      "Desktop migrations require a database connection string and a release SQL directory",
    );
  }

  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 10_000,
    options: "-c search_path=public -c timezone=UTC",
    max: 2,
  });
  pool.on("error", (error) => {
    const failure = safeFailure(error, "Idle desktop migration connection");
    console.warn(`${failure.code}: ${failure.message}`);
  });
  const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
  let phase = "Reading release SQL";
  try {
    const scripts = await loadScripts(migrationsDirectory);
    phase = "Opening desktop migration history and acquiring its lock";
    const migrator = new Migrator({
      db,
      migrationTableSchema: migrationSchema,
      migrationTableName: migrationTable,
      allowUnorderedMigrations: true,
      provider: {
        async getMigrations() {
          phase = "Validating desktop migration history";
          const baseline = await selectBaseline(db, scripts);
          const migrations = [
            baseline,
            ...[...scripts.versions.values()].filter(
              (script) => compareVersions(script.parts, baseline.parts) > 0,
            ),
          ];

          let firstPending = true;
          return Object.fromEntries(
            migrations.map((script) => [
              script.name,
              {
                async up(transaction) {
                  if (firstPending) {
                    phase = "Preparing history timestamps for shared SQL";
                    // A shipped migration reads the prior status migration's install
                    // time. Present that metadata only in this migration session.
                    await sql`
                  CREATE TEMP VIEW flyway_schema_history AS
                  SELECT
                    replace(substring(name FROM '![BV]([0-9._]+)__'), '_', '.') AS version,
                    timestamp::timestamptz AT TIME ZONE 'UTC' AS installed_on,
                    true AS success
                  FROM ${sql.table(`${migrationSchema}.${migrationTable}`)}
                `.execute(transaction);
                    firstPending = false;
                  }

                  for (const callback of scripts.callbacks) {
                    await executeScript(
                      transaction,
                      callback,
                      `Running ${callback.filename} before ${script.filename}`,
                    );
                  }

                  await executeScript(
                    transaction,
                    script,
                    `Running ${script.filename}`,
                  );
                  phase = `Recording or committing desktop migrations through ${script.filename}`;
                },
              },
            ]),
          );
        },
      },
    });

    const { error, results } = await migrator.migrateToLatest();
    if (error) {
      throw error;
    }

    return {
      applied: (results ?? []).map(({ migrationName }) =>
        scriptFilename(migrationName),
      ),
    };
  } catch (error) {
    throw safeFailure(error, phase);
  } finally {
    await db.destroy();
  }
}
