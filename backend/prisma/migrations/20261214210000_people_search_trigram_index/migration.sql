-- Supports case-insensitive substring matching on active users' full names.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "users_full_name_trgm_idx"
ON "users" USING GIN ("full_name" gin_trgm_ops)
WHERE "deleted_at" IS NULL;
