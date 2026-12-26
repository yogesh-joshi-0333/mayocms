CREATE INDEX IF NOT EXISTS "idx_comments_post_id" ON "comments" ("post_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_comments_status" ON "comments" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_revisions_post_id" ON "post_revisions" ("post_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_background_jobs_status_run_at" ON "background_jobs" ("status","run_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_background_jobs_type" ON "background_jobs" ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_posts_author" ON "posts" ("author_id");