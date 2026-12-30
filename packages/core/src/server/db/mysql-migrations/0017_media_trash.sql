-- Media trash (task 63): deleting a file sets deleted_at and keeps the bytes
-- until restore, permanent delete, or the retention purge. Null = in the library.
ALTER TABLE `media_assets` ADD `deleted_at` varchar(255);--> statement-breakpoint
CREATE INDEX `idx_media_deleted_at` ON `media_assets` (`deleted_at`);
