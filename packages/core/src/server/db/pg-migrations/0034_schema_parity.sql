-- Schema parity: roles.description and plugins.config_json were NOT NULL
-- with no default here while SQLite/MySQL allow NULL, so a row copied or
-- inserted without them failed only on PostgreSQL. Align to nullable.
-- forms.success_message also defaulted to different text here than on the
-- other engines (and than pg-schema.ts); align the database default.
ALTER TABLE "roles" ALTER COLUMN "description" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ALTER COLUMN "config_json" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "forms" ALTER COLUMN "success_message" SET DEFAULT 'Thank you! Your message has been received.';
