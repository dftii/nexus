-- CreateEnum
CREATE TYPE "moderation_action_type" AS ENUM ('WARN', 'TIMEOUT', 'TIMEOUT_REMOVE');

-- CreateEnum
CREATE TYPE "moderation_case_status" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN');

-- CreateEnum
CREATE TYPE "audit_actor_type" AS ENUM ('USER', 'BOT');

-- CreateTable
CREATE TABLE "moderation_cases" (
    "id" TEXT NOT NULL,
    "community_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "action_type" "moderation_action_type" NOT NULL,
    "target_discord_id" TEXT NOT NULL,
    "target_username" TEXT,
    "reason" TEXT NOT NULL,
    "duration_seconds" INTEGER,
    "moderator_id" TEXT,
    "moderator_discord_id" TEXT NOT NULL,
    "moderator_name" TEXT NOT NULL,
    "status" "moderation_case_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "error_code" TEXT,
    "error_message" TEXT,
    "timeout_until" TIMESTAMP(3),
    "verified_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "moderation_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "community_id" TEXT NOT NULL,
    "actor_type" "audit_actor_type" NOT NULL,
    "actor_user_id" TEXT,
    "actor_discord_id" TEXT,
    "actor_name" TEXT,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "correlation_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "moderation_cases_community_id_created_at_idx" ON "moderation_cases"("community_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "moderation_cases_community_id_target_discord_id_created_at_idx" ON "moderation_cases"("community_id", "target_discord_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "moderation_cases_status_created_at_idx" ON "moderation_cases"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_cases_community_id_request_id_key" ON "moderation_cases"("community_id", "request_id");

-- CreateIndex
CREATE INDEX "audit_events_community_id_created_at_idx" ON "audit_events"("community_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_events_community_id_entity_type_entity_id_idx" ON "audit_events"("community_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_events_community_id_action_created_at_idx" ON "audit_events"("community_id", "action", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_moderator_id_fkey" FOREIGN KEY ("moderator_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written (Prisma has no syntax for these). Ranges mirror src/lib/moderation.ts.
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_values_check" CHECK (
  "attempts" >= 0
  AND char_length("reason") BETWEEN 1 AND 512
  AND (("action_type" = 'TIMEOUT') = ("duration_seconds" IS NOT NULL))
  AND ("duration_seconds" IS NULL OR "duration_seconds" BETWEEN 60 AND 2419200)
);

-- At most one in-flight Discord-changing request per target: a second
-- TIMEOUT / TIMEOUT_REMOVE for the same member waits until the first ends.
CREATE UNIQUE INDEX "moderation_cases_one_active_per_target" ON "moderation_cases" ("community_id", "target_discord_id")
  WHERE "status" IN ('PENDING', 'RUNNING') AND "action_type" <> 'WARN';

-- The request part of a case is history: only its outcome fields may change.
-- (moderator_id may still become NULL when a user is deleted.)
CREATE FUNCTION "moderation_cases_request_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."community_id" IS DISTINCT FROM OLD."community_id"
    OR NEW."request_id" IS DISTINCT FROM OLD."request_id"
    OR NEW."action_type" IS DISTINCT FROM OLD."action_type"
    OR NEW."target_discord_id" IS DISTINCT FROM OLD."target_discord_id"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."duration_seconds" IS DISTINCT FROM OLD."duration_seconds"
    OR NEW."moderator_discord_id" IS DISTINCT FROM OLD."moderator_discord_id"
    OR NEW."moderator_name" IS DISTINCT FROM OLD."moderator_name"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'moderation case requests are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "moderation_cases_request_immutable" BEFORE UPDATE ON "moderation_cases"
  FOR EACH ROW EXECUTE FUNCTION "moderation_cases_request_immutable"();

-- Append-only audit trail: rows can be inserted, never updated or deleted.
-- (A community with audit events therefore cannot be deleted by cascade;
-- NEXUS never deletes communities.)
CREATE FUNCTION "audit_events_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_events_append_only" BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "audit_events_append_only"();
