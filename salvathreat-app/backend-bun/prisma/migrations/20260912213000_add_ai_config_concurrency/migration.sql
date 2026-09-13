-- AlterTable: per-config admission limits for AI generations (NULL = provider default)
ALTER TABLE "ai_configs" ADD COLUMN "max_concurrency" INTEGER,
ADD COLUMN "max_queue" INTEGER;
