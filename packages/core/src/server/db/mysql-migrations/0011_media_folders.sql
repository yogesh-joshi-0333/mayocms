CREATE TABLE `media_folders` (
  `id` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `parent_id` varchar(255),
  `created_at` varchar(255) NOT NULL DEFAULT (UTC_TIMESTAMP()),
  PRIMARY KEY (`id`),
  KEY `idx_media_folders_parent` (`parent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
ALTER TABLE `media_assets` ADD `folder_id` varchar(255);
--> statement-breakpoint
CREATE INDEX `idx_media_folder` ON `media_assets` (`folder_id`);
