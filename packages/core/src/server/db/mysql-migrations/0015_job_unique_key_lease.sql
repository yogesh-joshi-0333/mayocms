-- Background jobs: a unique key de-duplicates a waiting job, and a lease token fences each claim.
ALTER TABLE `background_jobs` ADD `unique_key` varchar(255);--> statement-breakpoint
ALTER TABLE `background_jobs` ADD `lease_token` varchar(255);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_background_jobs_unique_key` ON `background_jobs` (`unique_key`);
