-- CreateTable
CREATE TABLE "community_engagement_settings" (
    "community_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "xp_per_message" INTEGER NOT NULL DEFAULT 10,
    "cooldown_seconds" INTEGER NOT NULL DEFAULT 60,
    "daily_xp_cap" INTEGER NOT NULL DEFAULT 500,
    "enabled_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "community_engagement_settings_pkey" PRIMARY KEY ("community_id")
);

-- CreateTable
CREATE TABLE "community_member_experience" (
    "community_id" TEXT NOT NULL,
    "author_discord_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "total_xp" INTEGER NOT NULL DEFAULT 0,
    "last_awarded_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "community_member_experience_pkey" PRIMARY KEY ("community_id","author_discord_id")
);

-- CreateTable
CREATE TABLE "community_member_daily_experience" (
    "community_id" TEXT NOT NULL,
    "author_discord_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "xp" INTEGER NOT NULL DEFAULT 0,
    "awards" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "community_member_daily_experience_pkey" PRIMARY KEY ("community_id","author_discord_id","day")
);

-- CreateIndex
CREATE INDEX "community_member_experience_community_id_total_xp_author_di_idx" ON "community_member_experience"("community_id", "total_xp" DESC, "author_discord_id");

-- CreateIndex
CREATE INDEX "community_member_daily_experience_community_id_day_idx" ON "community_member_daily_experience"("community_id", "day");

-- AddForeignKey
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_member_experience" ADD CONSTRAINT "community_member_experience_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_member_daily_experience" ADD CONSTRAINT "community_member_daily_experience_community_id_fkey" FOREIGN KEY ("community_id") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written (Prisma has no CHECK syntax). Same ranges as src/lib/engagement.ts.
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_ranges_check" CHECK ("xp_per_message" BETWEEN 1 AND 100 AND "cooldown_seconds" BETWEEN 10 AND 3600 AND "daily_xp_cap" BETWEEN 100 AND 5000);
ALTER TABLE "community_member_experience" ADD CONSTRAINT "community_member_experience_total_xp_check" CHECK ("total_xp" >= 0);
ALTER TABLE "community_member_daily_experience" ADD CONSTRAINT "community_member_daily_experience_counts_check" CHECK ("xp" >= 0 AND "awards" >= 0);
