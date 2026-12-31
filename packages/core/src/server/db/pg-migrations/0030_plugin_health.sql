-- Plugin failure record (task 134): one row per plugin instead of one JSON
-- value in site_settings. Older settings records are imported by the health
-- service on first read. No foreign key: it outlives a keep-data uninstall.
CREATE TABLE IF NOT EXISTS "plugin_health" (
	"slug" text PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_failure_at" text,
	"crashes" text DEFAULT '[]' NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_plugin_health_last_failure_at" ON "plugin_health" ("last_failure_at");
