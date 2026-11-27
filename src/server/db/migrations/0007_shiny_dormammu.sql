ALTER TABLE `media_assets` ADD `wp_id` integer;--> statement-breakpoint
ALTER TABLE `posts` ADD `wp_id` integer;--> statement-breakpoint
ALTER TABLE `terms` ADD `wp_id` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `wp_id` integer;--> statement-breakpoint
UPDATE `users` SET `wp_id` = rowid WHERE `wp_id` IS NULL;--> statement-breakpoint
UPDATE `media_assets` SET `wp_id` = rowid WHERE `wp_id` IS NULL;--> statement-breakpoint
UPDATE `posts` SET `wp_id` = rowid WHERE `wp_id` IS NULL;--> statement-breakpoint
UPDATE `terms` SET `wp_id` = rowid WHERE `wp_id` IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_users_wp_id` ON `users`(`wp_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_media_assets_wp_id` ON `media_assets`(`wp_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_posts_wp_id` ON `posts`(`wp_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_terms_wp_id` ON `terms`(`wp_id`);--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_users_wp_id` AFTER INSERT ON `users` WHEN NEW.`wp_id` IS NULL BEGIN UPDATE `users` SET `wp_id` = COALESCE((SELECT MAX(`wp_id`) FROM `users` WHERE `id` != NEW.`id`), 0) + 1 WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_media_assets_wp_id` AFTER INSERT ON `media_assets` WHEN NEW.`wp_id` IS NULL BEGIN UPDATE `media_assets` SET `wp_id` = COALESCE((SELECT MAX(`wp_id`) FROM `media_assets` WHERE `id` != NEW.`id`), 0) + 1 WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_posts_wp_id` AFTER INSERT ON `posts` WHEN NEW.`wp_id` IS NULL BEGIN UPDATE `posts` SET `wp_id` = COALESCE((SELECT MAX(`wp_id`) FROM `posts` WHERE `id` != NEW.`id`), 0) + 1 WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_terms_wp_id` AFTER INSERT ON `terms` WHEN NEW.`wp_id` IS NULL BEGIN UPDATE `terms` SET `wp_id` = COALESCE((SELECT MAX(`wp_id`) FROM `terms` WHERE `id` != NEW.`id`), 0) + 1 WHERE `id` = NEW.`id`; END;