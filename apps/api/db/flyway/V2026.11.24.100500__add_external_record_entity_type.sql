-- Kept separate from the table migration: a new enum value cannot be used in the
-- transaction that adds it.
ALTER TYPE "EntityType" ADD VALUE IF NOT EXISTS 'EXTERNAL_RECORD';
