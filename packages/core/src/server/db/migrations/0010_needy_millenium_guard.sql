ALTER TABLE `posts` ADD `locale` text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `translation_group_id` text;--> statement-breakpoint
CREATE INDEX `idx_posts_locale` ON `posts` (`locale`);--> statement-breakpoint
CREATE INDEX `idx_posts_translation_group` ON `posts` (`translation_group_id`);