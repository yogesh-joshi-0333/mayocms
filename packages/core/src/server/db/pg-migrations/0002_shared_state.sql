CREATE TABLE IF NOT EXISTS "shared_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_shared_state_expires_at" ON "shared_state" USING btree ("expires_at");
