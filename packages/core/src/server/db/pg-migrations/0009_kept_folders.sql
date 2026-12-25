CREATE TABLE IF NOT EXISTS "kept_folders" (
	"path" text PRIMARY KEY NOT NULL,
	"mac" text NOT NULL,
	"data" text NOT NULL,
	"updated_at" text NOT NULL
);
