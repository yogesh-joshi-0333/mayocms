-- Declarative plugin migration ledger (task 135b, provisional number).
CREATE TABLE "plugin_migrations" (
	"id" text PRIMARY KEY NOT NULL,
	"plugin_slug" text NOT NULL,
	"step_id" text NOT NULL,
	"plugin_version" text NOT NULL,
	"checksum" text NOT NULL,
	"destructive" integer DEFAULT 0 NOT NULL,
	"applied_at" text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_plugin_migrations_plugin_step" ON "plugin_migrations" ("plugin_slug","step_id");--> statement-breakpoint
CREATE INDEX "idx_plugin_migrations_plugin" ON "plugin_migrations" ("plugin_slug");
