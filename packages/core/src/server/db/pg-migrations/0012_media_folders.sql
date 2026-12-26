CREATE TABLE IF NOT EXISTS "media_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"parent_id" text,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_media_folders_parent" ON "media_folders" ("parent_id");
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "folder_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_media_folder" ON "media_assets" ("folder_id");
