-- Per-table model snapshot before every Model Builder DDL change (task 149, provisional number).
CREATE TABLE IF NOT EXISTS `mayo_model_snapshots` (
	`id` varchar(255) NOT NULL,
	`model` varchar(191) NOT NULL,
	`prev_definition` longtext,
	`next_definition` longtext,
	`rows_json` longtext,
	`row_count` int DEFAULT 0 NOT NULL,
	`created_at` varchar(64) NOT NULL,
	`expires_at` varchar(64) NOT NULL,
	`rolled_back_at` varchar(64),
	CONSTRAINT `mayo_model_snapshots_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE INDEX `idx_model_snapshots_model` ON `mayo_model_snapshots` (`model`);
