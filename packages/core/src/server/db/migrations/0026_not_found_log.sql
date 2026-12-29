-- Public addresses that answered 404, counted for the redirect manager (#118). No IP or user agent.
CREATE TABLE `not_found_log` (
	`path` text PRIMARY KEY NOT NULL,
	`hits` integer DEFAULT 1 NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_not_found_log_hits` ON `not_found_log` (`hits`);
