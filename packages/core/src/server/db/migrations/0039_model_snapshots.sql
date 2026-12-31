-- Per-table model snapshot before every Model Builder DDL change (task 149,
-- provisional number: renumber in the morning chain if another batch lands
-- first). One row per change, kept 30 days, so `mayo models:rollback
-- <changeId> --confirm` can restore the definition and its records.
CREATE TABLE IF NOT EXISTS `mayo_model_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`model` text NOT NULL,
	`prev_definition` text,
	`next_definition` text,
	`rows_json` text,
	`row_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`rolled_back_at` text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_model_snapshots_model` ON `mayo_model_snapshots` (`model`);
