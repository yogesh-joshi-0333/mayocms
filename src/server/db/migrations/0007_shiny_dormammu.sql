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
CREATE TABLE IF NOT EXISTS `wp_id_sequences` (`entity` text PRIMARY KEY NOT NULL, `last_id` integer NOT NULL DEFAULT 0);--> statement-breakpoint
INSERT OR IGNORE INTO `wp_id_sequences` (`entity`, `last_id`) SELECT 'users', COALESCE(MAX(`wp_id`), 0) FROM `users`;--> statement-breakpoint
INSERT OR IGNORE INTO `wp_id_sequences` (`entity`, `last_id`) SELECT 'media_assets', COALESCE(MAX(`wp_id`), 0) FROM `media_assets`;--> statement-breakpoint
INSERT OR IGNORE INTO `wp_id_sequences` (`entity`, `last_id`) SELECT 'posts', COALESCE(MAX(`wp_id`), 0) FROM `posts`;--> statement-breakpoint
INSERT OR IGNORE INTO `wp_id_sequences` (`entity`, `last_id`) SELECT 'terms', COALESCE(MAX(`wp_id`), 0) FROM `terms`;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_users_wp_id` AFTER INSERT ON `users` WHEN NEW.`wp_id` IS NULL BEGIN INSERT INTO `wp_id_sequences` (`entity`, `last_id`) VALUES ('users', 1) ON CONFLICT(`entity`) DO UPDATE SET `last_id` = `last_id` + 1; UPDATE `users` SET `wp_id` = (SELECT `last_id` FROM `wp_id_sequences` WHERE `entity` = 'users') WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_media_assets_wp_id` AFTER INSERT ON `media_assets` WHEN NEW.`wp_id` IS NULL BEGIN INSERT INTO `wp_id_sequences` (`entity`, `last_id`) VALUES ('media_assets', 1) ON CONFLICT(`entity`) DO UPDATE SET `last_id` = `last_id` + 1; UPDATE `media_assets` SET `wp_id` = (SELECT `last_id` FROM `wp_id_sequences` WHERE `entity` = 'media_assets') WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_posts_wp_id` AFTER INSERT ON `posts` WHEN NEW.`wp_id` IS NULL BEGIN INSERT INTO `wp_id_sequences` (`entity`, `last_id`) VALUES ('posts', 1) ON CONFLICT(`entity`) DO UPDATE SET `last_id` = `last_id` + 1; UPDATE `posts` SET `wp_id` = (SELECT `last_id` FROM `wp_id_sequences` WHERE `entity` = 'posts') WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_terms_wp_id` AFTER INSERT ON `terms` WHEN NEW.`wp_id` IS NULL BEGIN INSERT INTO `wp_id_sequences` (`entity`, `last_id`) VALUES ('terms', 1) ON CONFLICT(`entity`) DO UPDATE SET `last_id` = `last_id` + 1; UPDATE `terms` SET `wp_id` = (SELECT `last_id` FROM `wp_id_sequences` WHERE `entity` = 'terms') WHERE `id` = NEW.`id`; END;