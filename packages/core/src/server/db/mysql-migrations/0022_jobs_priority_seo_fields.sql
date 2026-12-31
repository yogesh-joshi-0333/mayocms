-- Jobs priority + named queues (task 160) and SEO canonical/robots fields (task 116).
-- Provisional number: renumber after the earlier batches merge.
ALTER TABLE `background_jobs` ADD `priority` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `background_jobs` ADD `queue` varchar(255) DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_background_jobs_queue_priority` ON `background_jobs` (`queue`,`status`,`priority`,`run_at`);--> statement-breakpoint
ALTER TABLE `posts` ADD `canonical_url` longtext;--> statement-breakpoint
ALTER TABLE `posts` ADD `seo_robots` varchar(255);--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_title` longtext;--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_description` longtext;--> statement-breakpoint
ALTER TABLE `terms` ADD `canonical_url` longtext;--> statement-breakpoint
ALTER TABLE `terms` ADD `seo_robots` varchar(255);
