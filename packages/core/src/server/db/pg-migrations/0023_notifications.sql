-- Notification centre (tasks 79/80): admin bell rows + per-person preferences.
CREATE TABLE IF NOT EXISTS "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"link" text,
	"email_state" text DEFAULT 'none' NOT NULL,
	"read_at" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notifications_user_created" ON "notifications" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notifications_user_read" ON "notifications" ("user_id", "read_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notifications_email_state" ON "notifications" ("email_state");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notification_preferences" (
	"user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"category" text NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL,
	"email_mode" text DEFAULT 'instant' NOT NULL,
	"updated_at" text NOT NULL,
	PRIMARY KEY ("user_id", "category")
);
