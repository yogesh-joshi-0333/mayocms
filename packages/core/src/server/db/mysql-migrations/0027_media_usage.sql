-- Media usage index (task 63): where each asset is referenced, rebuilt from
-- content by the media usage service. The scan stays authoritative.
CREATE TABLE `media_usage` (
  `media_id` varchar(255) NOT NULL,
  `kind` varchar(32) NOT NULL,
  `referrer_id` varchar(191) NOT NULL,
  `label` longtext NOT NULL,
  `updated_at` varchar(64) NOT NULL,
  PRIMARY KEY (`media_id`, `kind`, `referrer_id`),
  KEY `idx_media_usage_referrer` (`kind`, `referrer_id`),
  CONSTRAINT `fk_media_usage_media` FOREIGN KEY (`media_id`) REFERENCES `media_assets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
