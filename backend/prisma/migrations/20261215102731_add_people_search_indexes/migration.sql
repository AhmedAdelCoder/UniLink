-- This is an empty migration.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS users_full_name_trgm
  ON users USING gin (full_name gin_trgm_ops);