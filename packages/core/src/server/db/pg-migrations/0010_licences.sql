CREATE TABLE IF NOT EXISTS "licences" (
	"id" text PRIMARY KEY NOT NULL,
	"origin" text NOT NULL,
	"site" text NOT NULL,
	"sealed_key" text NOT NULL,
	"updated_at" text NOT NULL
);
