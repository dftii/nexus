-- CreateEnum
CREATE TYPE "automation_trigger_type" AS ENUM ('MESSAGE_THRESHOLD');

-- CreateEnum
CREATE TYPE "automation_action_type" AS ENUM ('SEND_CHANNEL_MESSAGE');

-- CreateEnum
CREATE TYPE "automation_execution_status" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN');

-- AlterTable
ALTER TABLE "discord_channels" ADD COLUMN     "bot_can_send" BOOLEAN;

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" TEXT NOT NULL,
    "community_id" TEXT NOT NULL,
    "created_by_id" TEXT,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "trigger_type" "automation_trigger_type" NOT NULL,
    "trigger_config" JSONB NOT NULL,
    "action_type" "automation_action_type" NOT NULL,
    "action_config" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_executions" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "community_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "window_start" TIMESTAMP(3) NOT NULL,
    "status" "automation_execution_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "trigger_count" INTEGER NOT NULL,
    "discord_channel_id" TEXT NOT NULL,
    "discord_message_id" TEXT,
    "error_code" TEXT,
    "error_message" TEXT,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_executions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_rules_enabled_idx" ON "automation_rules"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_community_id_name_key" ON "automation_rules"("community_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "automation_executions_idempotency_key_key" ON "automation_executions"("idempotency_key");

-- CreateIndex
CREATE INDEX "automation_executions_rule_id_created_at_idx" ON "automation_executions"("rule_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_executions_community_id_created_at_idx" ON "automation_executions"("community_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_executions_status_idx" ON "automation_executions"("status");

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "automation_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Hand-written (Prisma has no CHECK syntax).
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_counts_check" CHECK ("attempts" >= 0 AND "trigger_count" >= 0);
