-- Add the response timestamp while preserving the existing lowercase status enum.
ALTER TABLE "connections" ADD COLUMN "responded_at" TIMESTAMP(3);

-- Cascading deletion matches the new Prisma relation declarations.
ALTER TABLE "connections" DROP CONSTRAINT "connections_requester_id_fkey";
ALTER TABLE "connections" DROP CONSTRAINT "connections_receiver_id_fkey";
ALTER TABLE "connections" ADD CONSTRAINT "connections_requester_id_fkey"
  FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "connections" ADD CONSTRAINT "connections_receiver_id_fkey"
  FOREIGN KEY ("receiver_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep these protections present even if the historical fix_connections
-- migration was recorded under a different migration name in an environment.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'connections_users_different'
  ) THEN
    ALTER TABLE "connections" ADD CONSTRAINT "connections_users_different"
      CHECK ("requester_id" <> "receiver_id");
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "connections_pair_idx"
  ON "connections" (
    LEAST("requester_id", "receiver_id"),
    GREATEST("requester_id", "receiver_id")
  ) WHERE "status" <> 'rejected' AND "status" <> 'removed';
CREATE INDEX IF NOT EXISTS "connections_requester_id_status_idx"
  ON "connections"("requester_id", "status");
CREATE INDEX IF NOT EXISTS "connections_receiver_id_status_idx"
  ON "connections"("receiver_id", "status");

-- Generalize student -> recruiter follows to user -> user follows.
ALTER TABLE "follows" DROP CONSTRAINT "follows_student_id_fkey";
ALTER TABLE "follows" DROP CONSTRAINT "follows_recruiter_id_fkey";
ALTER TABLE "follows" RENAME COLUMN "student_id" TO "follower_id";
ALTER TABLE "follows" RENAME COLUMN "recruiter_id" TO "following_id";
ALTER TABLE "follows" ADD CONSTRAINT "follows_follower_id_fkey"
  FOREIGN KEY ("follower_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follows" ADD CONSTRAINT "follows_following_id_fkey"
  FOREIGN KEY ("following_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follows" ADD CONSTRAINT "follows_users_different"
  CHECK ("follower_id" <> "following_id");

-- The old unique index follows the renamed columns automatically.
ALTER INDEX "follows_student_id_recruiter_id_key" RENAME TO "follows_follower_id_following_id_key";
ALTER INDEX "follows_recruiter_id_idx" RENAME TO "follows_following_id_idx";
CREATE INDEX "follows_follower_id_idx" ON "follows"("follower_id");
