-- Plugin failure record (task 134): one row per plugin instead of one JSON
-- value in site_settings, so a crash rewrites only that plugin's row and the
-- record can be cleared per plugin. Older settings records are imported by
-- the health service on first read. No foreign key: the record outlives a
-- keep-data uninstall, like the plugin data it describes.
CREATE TABLE `plugin_health` (
	`slug` text PRIMARY KEY NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`last_failure_at` text,
	`crashes` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_plugin_health_last_failure_at` ON `plugin_health` (`last_failure_at`);
