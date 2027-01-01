-- Schema parity: site_settings.is_public defaulted to true here and on MySQL
-- but false on PostgreSQL. A setting inserted without the flag must not
-- become public by accident, so every engine now defaults to false (all app
-- inserts already set it explicitly; existing rows keep their value).
-- SQLite cannot alter a column default in place, so the table is rebuilt
-- (same procedure as 0032; nothing references site_settings).
PRAGMA legacy_alter_table = ON;--> statement-breakpoint
ALTER TABLE `site_settings` RENAME TO `__site_settings_before_parity`;--> statement-breakpoint
CREATE TABLE `site_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`is_public` integer DEFAULT false NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);--> statement-breakpoint
INSERT INTO `site_settings` (`key`, `value`, `is_public`, `updated_at`) SELECT `key`, `value`, `is_public`, `updated_at` FROM `__site_settings_before_parity`;--> statement-breakpoint
DROP TABLE `__site_settings_before_parity`;--> statement-breakpoint
PRAGMA legacy_alter_table = OFF;
