CREATE TABLE `custom_field_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`post_type_id` text NOT NULL,
	`field_key` text NOT NULL,
	`field_label` text NOT NULL,
	`field_type` text NOT NULL,
	`is_required` integer DEFAULT false NOT NULL,
	`options_json` text,
	`default_value` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`post_type_id`) REFERENCES `custom_post_types`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_cfd_post_type` ON `custom_field_definitions` (`post_type_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cfd_post_type_key` ON `custom_field_definitions` (`post_type_id`,`field_key`);--> statement-breakpoint
CREATE TABLE `custom_post_types` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`singular_name` text NOT NULL,
	`plural_name` text NOT NULL,
	`description` text,
	`icon` text DEFAULT 'file-text' NOT NULL,
	`has_archive` integer DEFAULT true NOT NULL,
	`menu_position` integer DEFAULT 20 NOT NULL,
	`supports_editor` integer DEFAULT true NOT NULL,
	`supports_thumbnail` integer DEFAULT true NOT NULL,
	`supports_excerpt` integer DEFAULT true NOT NULL,
	`supports_custom_fields` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_post_types_slug_unique` ON `custom_post_types` (`slug`);--> statement-breakpoint
CREATE INDEX `idx_cpt_slug` ON `custom_post_types` (`slug`);--> statement-breakpoint
CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`file_name` text NOT NULL,
	`original_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`file_size` integer NOT NULL,
	`width` integer,
	`height` integer,
	`alt_text` text,
	`variants_json` text,
	`uploaded_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_media_uploaded_by` ON `media_assets` (`uploaded_by`);--> statement-breakpoint
CREATE TABLE `post_custom_fields` (
	`post_id` text NOT NULL,
	`field_definition_id` text NOT NULL,
	`field_value` text,
	PRIMARY KEY(`post_id`, `field_definition_id`),
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_definition_id`) REFERENCES `custom_field_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pcf_post` ON `post_custom_fields` (`post_id`);--> statement-breakpoint
CREATE TABLE `post_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`author_id` text NOT NULL,
	`title` text NOT NULL,
	`content_blocks` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_revisions_post_id` ON `post_revisions` (`post_id`);--> statement-breakpoint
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
	FOREIGN KEY (`post_type_slug`) REFERENCES `custom_post_types`(`slug`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`featured_image_id`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_posts_type_slug` ON `posts` (`post_type_slug`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_posts_type_slug` ON `posts` (`post_type_slug`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_posts_status` ON `posts` (`status`);--> statement-breakpoint
CREATE INDEX `idx_posts_author` ON `posts` (`author_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_published_at` ON `posts` (`published_at`);