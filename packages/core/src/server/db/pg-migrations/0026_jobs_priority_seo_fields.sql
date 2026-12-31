-- Jobs priority + named queues (task 160) and SEO canonical/robots fields (task 116).
-- Provisional number: renumber after the earlier batches merge.
ALTER TABLE "background_jobs" ADD COLUMN "priority" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN "queue" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_background_jobs_queue_priority" ON "background_jobs" ("queue","status","priority","run_at");--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "canonical_url" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "seo_robots" text;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "seo_title" text;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "seo_description" text;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "canonical_url" text;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "seo_robots" text;
