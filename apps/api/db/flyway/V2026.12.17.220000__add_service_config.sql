-- Typed, independently versioned Service settings. The first entry is
-- `testing` (not wanted / not yet). Nullable: a Service with nothing recorded
-- keeps NULL and behaves as before.
ALTER TABLE services ADD COLUMN IF NOT EXISTS config JSONB;
