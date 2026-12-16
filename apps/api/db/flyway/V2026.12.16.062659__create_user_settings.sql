-- One person's preferences, account-wide or per project, one row per family.
CREATE TABLE "user_settings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "project_id" TEXT,
    "family" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "persistence_revision" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_settings_scope_check" CHECK (
        ("scope" = 'account' AND "project_id" IS NULL)
        OR ("scope" = 'project' AND "project_id" IS NOT NULL)
    ),
    CONSTRAINT "user_settings_schema_version_check" CHECK ("schema_version" >= 1),
    CONSTRAINT "user_settings_persistence_revision_check" CHECK ("persistence_revision" >= 1),
    CONSTRAINT "user_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "user_settings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Two partial indexes: a single one over a null project would allow duplicate account rows.
CREATE UNIQUE INDEX "user_settings_account_key" ON "user_settings"("user_id", "family") WHERE "project_id" IS NULL;
CREATE UNIQUE INDEX "user_settings_project_key" ON "user_settings"("user_id", "project_id", "family") WHERE "project_id" IS NOT NULL;
CREATE INDEX "user_settings_project_id_idx" ON "user_settings"("project_id");
