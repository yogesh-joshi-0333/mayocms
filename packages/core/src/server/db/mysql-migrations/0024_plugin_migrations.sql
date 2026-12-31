-- Declarative plugin migration ledger (task 135b, provisional number).
CREATE TABLE `plugin_migrations` (
	`id` varchar(255) NOT NULL,
	`plugin_slug` varchar(191) NOT NULL,
	`step_id` varchar(191) NOT NULL,
	`plugin_version` varchar(64) NOT NULL,
	`checksum` varchar(64) NOT NULL,
	`destructive` int DEFAULT 0 NOT NULL,
	`applied_at` varchar(64) NOT NULL,
	CONSTRAINT `plugin_migrations_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_plugin_migrations_plugin_step` ON `plugin_migrations` (`plugin_slug`,`step_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_migrations_plugin` ON `plugin_migrations` (`plugin_slug`);
