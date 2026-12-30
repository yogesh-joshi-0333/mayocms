-- posts.parent_id becomes a real foreign key (task 61): ON DELETE SET NULL is
-- the backstop for the app-level re-parenting on delete, so a missed path can
-- never leave a child pointing at a post that is gone. Orphan and self
-- parents left by older versions are cleared first; the posts themselves stay.
-- SQLite cannot add a foreign key in place, so the table is rebuilt.
-- The migration runner switches foreign_keys OFF around migrations (SQLite's
-- recommended table-rebuild procedure, and the only way the rename below does
-- not rewrite or cascade into the child tables: post_terms, comments, ...),
-- then back ON and checks this table. defer_foreign_keys lets children be
-- copied before their parents.
UPDATE `posts` SET `parent_id` = NULL WHERE `parent_id` IS NOT NULL AND (`parent_id` = `id` OR `parent_id` NOT IN (SELECT `id` FROM `posts`));--> statement-breakpoint
PRAGMA legacy_alter_table = ON;--> statement-breakpoint
ALTER TABLE `posts` RENAME TO `__posts_before_parent_fk`;--> statement-breakpoint
CREATE TABLE `posts` (
	`id` text PRIMARY KEY NOT NULL,
	`post_type_slug` text NOT NULL,
	`title` text NOT NULL,
	`slug` text NOT NULL,
	`excerpt` text,
	`content_blocks` text NOT NULL,
	`featured_image_id` text,
	`author_id` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`published_at` text,
	`seo_title` text,
	`seo_description` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`parent_id` text,
	`is_sticky` integer DEFAULT false NOT NULL,
	`wp_id` integer,
	`locale` text DEFAULT 'en' NOT NULL,
	`translation_group_id` text,
	`visibility` text DEFAULT 'public' NOT NULL,
	`og_image` text,
	`post_password_hash` text,
	`embeds_click_to_load` integer,
	FOREIGN KEY (`post_type_slug`) REFERENCES `custom_post_types`(`slug`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`featured_image_id`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`parent_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
PRAGMA defer_foreign_keys = ON;--> statement-breakpoint
INSERT INTO `posts` (`id`, `post_type_slug`, `title`, `slug`, `excerpt`, `content_blocks`, `featured_image_id`, `author_id`, `status`, `published_at`, `seo_title`, `seo_description`, `created_at`, `updated_at`, `parent_id`, `is_sticky`, `wp_id`, `locale`, `translation_group_id`, `visibility`, `og_image`, `post_password_hash`, `embeds_click_to_load`) SELECT `id`, `post_type_slug`, `title`, `slug`, `excerpt`, `content_blocks`, `featured_image_id`, `author_id`, `status`, `published_at`, `seo_title`, `seo_description`, `created_at`, `updated_at`, `parent_id`, `is_sticky`, `wp_id`, `locale`, `translation_group_id`, `visibility`, `og_image`, `post_password_hash`, `embeds_click_to_load` FROM `__posts_before_parent_fk`;--> statement-breakpoint
DROP TABLE `__posts_before_parent_fk`;--> statement-breakpoint
PRAGMA legacy_alter_table = OFF;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_posts_type_slug` ON `posts` (`post_type_slug`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_posts_type_slug` ON `posts` (`post_type_slug`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_posts_status` ON `posts` (`status`);--> statement-breakpoint
CREATE INDEX `idx_posts_author` ON `posts` (`author_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_published_at` ON `posts` (`published_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_posts_wp_id` ON `posts`(`wp_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_locale` ON `posts` (`locale`);--> statement-breakpoint
CREATE INDEX `idx_posts_translation_group` ON `posts` (`translation_group_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_type_status_created` ON `posts` (`post_type_slug`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_posts_type_created` ON `posts` (`post_type_slug`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_posts_status_order` ON `posts` (`status`,`is_sticky`,`published_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_posts_type_status_order` ON `posts` (`post_type_slug`,`status`,`is_sticky`,`published_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_posts_parent` ON `posts` (`parent_id`);--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_posts_wp_id` AFTER INSERT ON `posts` WHEN NEW.`wp_id` IS NULL BEGIN INSERT INTO `wp_id_sequences` (`entity`, `last_id`) VALUES ('posts', 1) ON CONFLICT(`entity`) DO UPDATE SET `last_id` = `last_id` + 1; UPDATE `posts` SET `wp_id` = (SELECT `last_id` FROM `wp_id_sequences` WHERE `entity` = 'posts') WHERE `id` = NEW.`id`; END;
