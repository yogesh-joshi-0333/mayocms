-- Media trash (task 63): deleting a file sets deleted_at and keeps the bytes
-- until restore, permanent delete, or the retention purge. Null = in the library.
ALTER TABLE "media_assets" ADD COLUMN "deleted_at" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_media_deleted_at" ON "media_assets" ("deleted_at");
