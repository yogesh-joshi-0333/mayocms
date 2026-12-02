-- Mayo MySQL 8.0+ / MariaDB 10.6+ baseline: the same schema as SQLite migrations 0000-0016.
-- Hand-checked; TEXT defaults use expression syntax (''), search uses the FULLTEXT index at the end.
CREATE TABLE `application_passwords` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`token_hash` varchar(255) NOT NULL,
	`last_used_at` varchar(255),
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `application_passwords_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `background_jobs` (
	`id` varchar(255) NOT NULL,
	`type` varchar(255) NOT NULL,
	`payload_json` longtext NOT NULL,
	`status` varchar(255) NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`max_attempts` int NOT NULL DEFAULT 3,
	`run_at` varchar(255) NOT NULL,
	`locked_at` varchar(255),
	`completed_at` varchar(255),
	`last_error` longtext,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `background_jobs_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `comments` (
	`id` varchar(255) NOT NULL,
	`post_id` varchar(255) NOT NULL,
	`author_name` longtext NOT NULL,
	`author_email` longtext NOT NULL,
	`user_id` varchar(255),
	`content` longtext NOT NULL,
	`status` varchar(255) NOT NULL DEFAULT 'pending',
	`parent_id` varchar(255),
	`ip_address` longtext,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `comments_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `custom_field_definitions` (
	`id` varchar(255) NOT NULL,
	`post_type_id` varchar(255) NOT NULL,
	`field_key` varchar(255) NOT NULL,
	`field_label` longtext NOT NULL,
	`field_type` varchar(255) NOT NULL,
	`is_required` boolean NOT NULL DEFAULT false,
	`options_json` longtext,
	`default_value` longtext,
	`sort_order` int NOT NULL DEFAULT 0,
	CONSTRAINT `custom_field_definitions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_cfd_post_type_key` UNIQUE(`post_type_id`,`field_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `custom_post_types` (
	`id` varchar(255) NOT NULL,
	`slug` varchar(255) NOT NULL,
	`singular_name` longtext NOT NULL,
	`plural_name` longtext NOT NULL,
	`description` longtext,
	`icon` varchar(255) NOT NULL DEFAULT 'file-text',
	`has_archive` boolean NOT NULL DEFAULT true,
	`menu_position` int NOT NULL DEFAULT 20,
	`supports_editor` boolean NOT NULL DEFAULT true,
	`supports_thumbnail` boolean NOT NULL DEFAULT true,
	`supports_excerpt` boolean NOT NULL DEFAULT true,
	`supports_custom_fields` boolean NOT NULL DEFAULT true,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `custom_post_types_id` PRIMARY KEY(`id`),
	CONSTRAINT `custom_post_types_slug_unique` UNIQUE(`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `form_submissions` (
	`id` varchar(255) NOT NULL,
	`form_id` varchar(255) NOT NULL,
	`data_json` longtext NOT NULL,
	`ip_address` longtext,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `form_submissions_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `forms` (
	`id` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`slug` varchar(255) NOT NULL,
	`fields_json` longtext NOT NULL,
	`notify_email` longtext,
	`success_message` longtext NOT NULL DEFAULT ('Thank you! Your message has been received.'),
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `forms_id` PRIMARY KEY(`id`),
	CONSTRAINT `forms_slug_unique` UNIQUE(`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `media_assets` (
	`id` varchar(255) NOT NULL,
	`wp_id` int,
	`file_name` longtext NOT NULL,
	`original_name` longtext NOT NULL,
	`mime_type` varchar(255) NOT NULL,
	`file_size` bigint NOT NULL,
	`width` int,
	`height` int,
	`alt_text` longtext,
	`variants_json` longtext,
	`uploaded_by` varchar(255) NOT NULL,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `media_assets_id` PRIMARY KEY(`id`),
	CONSTRAINT `idx_media_assets_wp_id` UNIQUE(`wp_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `menus` (
	`id` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`slug` varchar(255) NOT NULL,
	`location` varchar(255) NOT NULL DEFAULT 'none',
	`items_json` longtext NOT NULL,
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `menus_id` PRIMARY KEY(`id`),
	CONSTRAINT `menus_slug_unique` UNIQUE(`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `passkeys` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`credential_id` varchar(768) NOT NULL,
	`public_key_spki` longtext NOT NULL,
	`algorithm` int NOT NULL DEFAULT -7,
	`counter` bigint NOT NULL DEFAULT 0,
	`name` longtext NOT NULL,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `passkeys_id` PRIMARY KEY(`id`),
	CONSTRAINT `passkeys_credential_id_unique` UNIQUE(`credential_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `password_reset_tokens` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`token_hash` varchar(255) NOT NULL,
	`purpose` varchar(255) NOT NULL DEFAULT 'password_reset',
	`expires_at` varchar(255) NOT NULL,
	`used_at` varchar(255),
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `password_reset_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `password_reset_tokens_token_hash_unique` UNIQUE(`token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `permissions` (
	`id` varchar(255) NOT NULL,
	`description` longtext NOT NULL,
	CONSTRAINT `permissions_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `plugins` (
	`slug` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`version` varchar(255) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT false,
	`config_json` longtext,
	`installed_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `plugins_slug` PRIMARY KEY(`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `post_custom_fields` (
	`post_id` varchar(255) NOT NULL,
	`field_definition_id` varchar(255) NOT NULL,
	`field_value` longtext,
	CONSTRAINT `post_custom_fields_post_id_field_definition_id_pk` PRIMARY KEY(`post_id`,`field_definition_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `post_revisions` (
	`id` varchar(255) NOT NULL,
	`post_id` varchar(255) NOT NULL,
	`author_id` varchar(255) NOT NULL,
	`title` longtext NOT NULL,
	`content_blocks` longtext NOT NULL,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `post_revisions_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `post_terms` (
	`post_id` varchar(255) NOT NULL,
	`term_id` varchar(255) NOT NULL,
	CONSTRAINT `post_terms_post_id_term_id_pk` PRIMARY KEY(`post_id`,`term_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `posts` (
	`id` varchar(255) NOT NULL,
	`wp_id` int,
	`post_type_slug` varchar(255) NOT NULL,
	`title` longtext NOT NULL,
	`slug` varchar(255) NOT NULL,
	`excerpt` longtext,
	`content_blocks` longtext NOT NULL,
	`featured_image_id` varchar(255),
	`author_id` varchar(255) NOT NULL,
	`status` varchar(255) NOT NULL DEFAULT 'draft',
	`visibility` varchar(255) NOT NULL DEFAULT 'public',
	`is_sticky` boolean NOT NULL DEFAULT false,
	`published_at` varchar(255),
	`seo_title` longtext,
	`seo_description` longtext,
	`og_image` longtext,
	`parent_id` varchar(255),
	`locale` varchar(255) NOT NULL DEFAULT 'en',
	`translation_group_id` varchar(255),
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `posts_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_posts_type_slug` UNIQUE(`post_type_slug`,`slug`),
	CONSTRAINT `idx_posts_wp_id` UNIQUE(`wp_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `redirects` (
	`id` varchar(255) NOT NULL,
	`from_path` varchar(768) NOT NULL,
	`to_url` longtext NOT NULL,
	`status_code` int NOT NULL DEFAULT 301,
	`hits` int NOT NULL DEFAULT 0,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `redirects_id` PRIMARY KEY(`id`),
	CONSTRAINT `redirects_from_path_unique` UNIQUE(`from_path`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `role_permissions` (
	`role_id` varchar(255) NOT NULL,
	`permission_id` varchar(255) NOT NULL,
	CONSTRAINT `role_permissions_role_id_permission_id_pk` PRIMARY KEY(`role_id`,`permission_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `roles` (
	`id` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`description` longtext,
	`is_system` boolean NOT NULL DEFAULT false,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `roles_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`ip_address` longtext,
	`user_agent` longtext,
	`expires_at` varchar(255) NOT NULL,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `sessions_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `shared_state` (
	`key` varchar(768) NOT NULL,
	`value` longtext NOT NULL DEFAULT (''),
	`count` int NOT NULL DEFAULT 0,
	`expires_at` bigint NOT NULL,
	CONSTRAINT `shared_state_key` PRIMARY KEY(`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `site_settings` (
	`key` varchar(255) NOT NULL,
	`value` longtext NOT NULL,
	`is_public` boolean NOT NULL DEFAULT true,
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `site_settings_key` PRIMARY KEY(`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `taxonomies` (
	`id` varchar(255) NOT NULL,
	`slug` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`hierarchical` boolean NOT NULL DEFAULT false,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `taxonomies_id` PRIMARY KEY(`id`),
	CONSTRAINT `taxonomies_slug_unique` UNIQUE(`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `terms` (
	`id` varchar(255) NOT NULL,
	`wp_id` int,
	`taxonomy_slug` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`slug` varchar(255) NOT NULL,
	`description` longtext,
	`parent_id` varchar(255),
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `terms_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_terms_tax_slug` UNIQUE(`taxonomy_slug`,`slug`),
	CONSTRAINT `idx_terms_wp_id` UNIQUE(`wp_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `user_totp` (
	`user_id` varchar(255) NOT NULL,
	`secret` longtext NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`last_used_step` bigint NOT NULL DEFAULT 0,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `user_totp_user_id` PRIMARY KEY(`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `users` (
	`id` varchar(255) NOT NULL,
	`wp_id` int,
	`username` varchar(255) NOT NULL,
	`email` varchar(255) NOT NULL,
	`password_hash` longtext NOT NULL,
	`display_name` longtext NOT NULL,
	`avatar_url` longtext,
	`role_id` varchar(255) NOT NULL,
	`status` varchar(255) NOT NULL DEFAULT 'active',
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_username_unique` UNIQUE(`username`),
	CONSTRAINT `users_email_unique` UNIQUE(`email`),
	CONSTRAINT `idx_users_wp_id` UNIQUE(`wp_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`id` varchar(255) NOT NULL,
	`webhook_id` varchar(255) NOT NULL,
	`event` varchar(255) NOT NULL,
	`payload_json` longtext NOT NULL,
	`status` varchar(255) NOT NULL DEFAULT 'pending',
	`response_status` int,
	`response_body` longtext,
	`attempts` int NOT NULL DEFAULT 0,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`delivered_at` varchar(255),
	CONSTRAINT `webhook_deliveries_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` varchar(255) NOT NULL,
	`name` longtext NOT NULL,
	`url` longtext NOT NULL,
	`events_json` longtext NOT NULL,
	`secret` longtext NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	`updated_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
	CONSTRAINT `webhooks_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
CREATE TABLE `wp_id_sequences` (
	`entity` varchar(255) NOT NULL,
	`last_id` int NOT NULL DEFAULT 0,
	CONSTRAINT `wp_id_sequences_entity` PRIMARY KEY(`entity`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
ALTER TABLE `application_passwords` ADD CONSTRAINT `application_passwords_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comments` ADD CONSTRAINT `comments_post_id_posts_id_fk` FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comments` ADD CONSTRAINT `comments_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `custom_field_definitions` ADD CONSTRAINT `custom_field_definitions_post_type_id_custom_post_types_id_fk` FOREIGN KEY (`post_type_id`) REFERENCES `custom_post_types`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `form_submissions` ADD CONSTRAINT `form_submissions_form_id_forms_id_fk` FOREIGN KEY (`form_id`) REFERENCES `forms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `media_assets` ADD CONSTRAINT `media_assets_uploaded_by_users_id_fk` FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `passkeys` ADD CONSTRAINT `passkeys_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `password_reset_tokens` ADD CONSTRAINT `password_reset_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_custom_fields` ADD CONSTRAINT `post_custom_fields_post_id_posts_id_fk` FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_custom_fields` ADD CONSTRAINT `post_custom_fields_field_definition_id_fk` FOREIGN KEY (`field_definition_id`) REFERENCES `custom_field_definitions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_revisions` ADD CONSTRAINT `post_revisions_post_id_posts_id_fk` FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_revisions` ADD CONSTRAINT `post_revisions_author_id_users_id_fk` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_terms` ADD CONSTRAINT `post_terms_post_id_posts_id_fk` FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `post_terms` ADD CONSTRAINT `post_terms_term_id_terms_id_fk` FOREIGN KEY (`term_id`) REFERENCES `terms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `posts` ADD CONSTRAINT `posts_post_type_slug_custom_post_types_slug_fk` FOREIGN KEY (`post_type_slug`) REFERENCES `custom_post_types`(`slug`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `posts` ADD CONSTRAINT `posts_featured_image_id_media_assets_id_fk` FOREIGN KEY (`featured_image_id`) REFERENCES `media_assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `posts` ADD CONSTRAINT `posts_author_id_users_id_fk` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_role_id_roles_id_fk` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_permission_id_permissions_id_fk` FOREIGN KEY (`permission_id`) REFERENCES `permissions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `terms` ADD CONSTRAINT `terms_taxonomy_slug_taxonomies_slug_fk` FOREIGN KEY (`taxonomy_slug`) REFERENCES `taxonomies`(`slug`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_totp` ADD CONSTRAINT `user_totp_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_role_id_roles_id_fk` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `webhook_deliveries` ADD CONSTRAINT `webhook_deliveries_webhook_id_webhooks_id_fk` FOREIGN KEY (`webhook_id`) REFERENCES `webhooks`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_app_passwords_user` ON `application_passwords` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_background_jobs_status_run_at` ON `background_jobs` (`status`,`run_at`);--> statement-breakpoint
CREATE INDEX `idx_background_jobs_type` ON `background_jobs` (`type`);--> statement-breakpoint
CREATE INDEX `idx_comments_post_id` ON `comments` (`post_id`);--> statement-breakpoint
CREATE INDEX `idx_comments_status` ON `comments` (`status`);--> statement-breakpoint
CREATE INDEX `idx_form_submissions_form_id` ON `form_submissions` (`form_id`);--> statement-breakpoint
CREATE INDEX `idx_media_uploaded_by` ON `media_assets` (`uploaded_by`);--> statement-breakpoint
CREATE INDEX `idx_passkeys_user` ON `passkeys` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_password_reset_user` ON `password_reset_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_revisions_post_id` ON `post_revisions` (`post_id`);--> statement-breakpoint
CREATE INDEX `idx_post_terms_term` ON `post_terms` (`term_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_status` ON `posts` (`status`);--> statement-breakpoint
CREATE INDEX `idx_posts_author` ON `posts` (`author_id`);--> statement-breakpoint
CREATE INDEX `idx_posts_published_at` ON `posts` (`published_at`);--> statement-breakpoint
CREATE INDEX `idx_posts_locale` ON `posts` (`locale`);--> statement-breakpoint
CREATE INDEX `idx_posts_translation_group` ON `posts` (`translation_group_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_user_id` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_expires_at` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_shared_state_expires_at` ON `shared_state` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_users_role` ON `users` (`role_id`);--> statement-breakpoint
CREATE INDEX `idx_webhook_deliveries_webhook` ON `webhook_deliveries` (`webhook_id`);--> statement-breakpoint
CREATE INDEX `idx_webhook_deliveries_status` ON `webhook_deliveries` (`status`);--> statement-breakpoint
CREATE FULLTEXT INDEX `ft_posts_title_excerpt` ON `posts` (`title`,`excerpt`);
