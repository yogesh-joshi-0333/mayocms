-- Background jobs: a unique key de-duplicates a waiting job, and a lease token fences each claim.
ALTER TABLE "background_jobs" ADD COLUMN "unique_key" text;--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN "lease_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_background_jobs_unique_key" ON "background_jobs" ("unique_key");
