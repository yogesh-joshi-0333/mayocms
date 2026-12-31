-- Jobs priority + named queues (task 160) and SEO canonical/robots fields
-- (task 116: posts canonical_url/seo_robots, terms gain the full SEO set).
-- Provisional number: renumber after the 0032-0035 batches merge.
ALTER TABLE `background_jobs` ADD `priority` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `background_jobs` ADD `queue` text DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_background_jobs_queue_priority` ON `background_jobs` (`queue`,`status`,`priority`,`run_at`);--> statement-breakpoint
ALTER TABLE `posts` ADD `canonical_url` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `seo_robots` text;--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_title` text;--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_description` text;--> statement-breakpoint
ALTER TABLE `terms` ADD `canonical_url` text;--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_robots` text;
