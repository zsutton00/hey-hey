-- External Records: durable, project-scoped pointers to provider-owned information.
-- Pointer and discovery facts only. Provider bodies, snapshots and history are never stored.

CREATE TYPE external_record_provider AS ENUM ('GITHUB');
CREATE TYPE external_record_type AS ENUM ('GITHUB_PULL_REQUEST');

CREATE TABLE external_records (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    organization_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    integration_id TEXT NOT NULL,
    provider external_record_provider NOT NULL,
    record_type external_record_type NOT NULL,
    provider_external_id TEXT NOT NULL,
    source_url TEXT NOT NULL,
    display_label TEXT NOT NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    source_updated_at TIMESTAMPTZ,
    -- Increments only when the pointer or a searchable discovery fact changes.
    revision INTEGER NOT NULL DEFAULT 1,
    schema_version INTEGER NOT NULL DEFAULT 1,
    locator JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_external_records_organization
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    CONSTRAINT fk_external_records_project
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    CONSTRAINT fk_external_records_integration
      FOREIGN KEY (integration_id) REFERENCES integrations(id) ON DELETE CASCADE,
    CONSTRAINT ux_external_records_integration_type_identity
      UNIQUE (integration_id, record_type, provider_external_id),
    CONSTRAINT ck_external_records_revision_positive CHECK (revision >= 1),
    CONSTRAINT ck_external_records_schema_version_positive CHECK (schema_version >= 1)
);

CREATE INDEX ix_external_records_project_observed
  ON external_records (project_id, observed_at DESC, id DESC);

CREATE INDEX ix_external_records_project_provider_type_observed
  ON external_records (project_id, provider, record_type, observed_at DESC, id DESC);

CREATE INDEX ix_external_records_organization_project
  ON external_records (organization_id, project_id);

CREATE INDEX ix_external_records_display_label_trgm
  ON external_records USING GIN (display_label gin_trgm_ops);

CREATE INDEX ix_external_records_provider_external_id_trgm
  ON external_records USING GIN (provider_external_id gin_trgm_ops);
