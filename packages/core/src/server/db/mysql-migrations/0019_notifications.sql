-- Notification centre (tasks 79/80): admin bell rows + per-person preferences.
CREATE TABLE `notifications` (
  `id` varchar(255) NOT NULL,
  `user_id` varchar(255) NOT NULL,
  `category` varchar(64) NOT NULL,
  `title` longtext NOT NULL,
  `body` longtext NOT NULL,
  `link` longtext,
  `email_state` varchar(16) NOT NULL DEFAULT 'none',
  `read_at` varchar(64),
  `created_at` varchar(64) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notifications_user_created` (`user_id`, `created_at`),
  KEY `idx_notifications_user_read` (`user_id`, `read_at`),
  KEY `idx_notifications_email_state` (`email_state`),
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;--> statement-breakpoint
CREATE TABLE `notification_preferences` (
  `user_id` varchar(255) NOT NULL,
  `category` varchar(64) NOT NULL,
  `in_app` boolean NOT NULL DEFAULT true,
  `email_mode` varchar(16) NOT NULL DEFAULT 'instant',
  `updated_at` varchar(64) NOT NULL,
  PRIMARY KEY (`user_id`, `category`),
  CONSTRAINT `fk_notification_preferences_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
