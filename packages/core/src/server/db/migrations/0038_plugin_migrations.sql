-- Declarative plugin migration ledger (task 135b, provisional number: renumber
-- in the morning chain if another batch lands first). One row per applied
-- plugin step; a step is never run twice. No foreign key to plugins: the
-- ledger is kept when a plugin is deleted with its data kept, so reinstalling
-- the same plugin does not re-run steps against the data that stayed.
CREATE TABLE `plugin_migrations` (
	`id` text PRIMARY KEY NOT NULL,
	`plugin_slug` text NOT NULL,
	`step_id` text NOT NULL,
	`plugin_version` text NOT NULL,
	`checksum` text NOT NULL,
	`destructive` integer DEFAULT 0 NOT NULL,
	`applied_at` text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_migrations_plugin_step` ON `plugin_migrations` (`plugin_slug`,`step_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_migrations_plugin` ON `plugin_migrations` (`plugin_slug`);
