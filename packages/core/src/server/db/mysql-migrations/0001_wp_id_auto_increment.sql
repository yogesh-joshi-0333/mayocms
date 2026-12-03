-- WordPress-style integer ids (wp_id), like the SQLite triggers of migration 0007: backfill, then AUTO_INCREMENT
-- (unique index already there). No triggers: CREATE TRIGGER needs SUPER on MySQL servers with binary logging.
UPDATE `users` AS t JOIN (SELECT `id`, (SELECT COALESCE(MAX(`wp_id`), 0) FROM `users`) + ROW_NUMBER() OVER (ORDER BY `created_at`, `id`) AS n FROM `users` WHERE `wp_id` IS NULL) AS s ON t.`id` = s.`id` SET t.`wp_id` = s.n;
--> statement-breakpoint
ALTER TABLE `users` MODIFY `wp_id` int NOT NULL AUTO_INCREMENT;
--> statement-breakpoint
UPDATE `media_assets` AS t JOIN (SELECT `id`, (SELECT COALESCE(MAX(`wp_id`), 0) FROM `media_assets`) + ROW_NUMBER() OVER (ORDER BY `created_at`, `id`) AS n FROM `media_assets` WHERE `wp_id` IS NULL) AS s ON t.`id` = s.`id` SET t.`wp_id` = s.n;
--> statement-breakpoint
ALTER TABLE `media_assets` MODIFY `wp_id` int NOT NULL AUTO_INCREMENT;
--> statement-breakpoint
UPDATE `posts` AS t JOIN (SELECT `id`, (SELECT COALESCE(MAX(`wp_id`), 0) FROM `posts`) + ROW_NUMBER() OVER (ORDER BY `created_at`, `id`) AS n FROM `posts` WHERE `wp_id` IS NULL) AS s ON t.`id` = s.`id` SET t.`wp_id` = s.n;
--> statement-breakpoint
ALTER TABLE `posts` MODIFY `wp_id` int NOT NULL AUTO_INCREMENT;
--> statement-breakpoint
UPDATE `terms` AS t JOIN (SELECT `id`, (SELECT COALESCE(MAX(`wp_id`), 0) FROM `terms`) + ROW_NUMBER() OVER (ORDER BY `created_at`, `id`) AS n FROM `terms` WHERE `wp_id` IS NULL) AS s ON t.`id` = s.`id` SET t.`wp_id` = s.n;
--> statement-breakpoint
ALTER TABLE `terms` MODIFY `wp_id` int NOT NULL AUTO_INCREMENT;
