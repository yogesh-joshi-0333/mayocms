INSERT OR IGNORE INTO `permissions` (`id`, `description`) VALUES ('comments:moderate', 'Review, approve, edit and delete comments from everyone');--> statement-breakpoint
INSERT OR IGNORE INTO `permissions` (`id`, `description`) VALUES ('forms:manage', 'Build forms and read everyone''s form submissions');--> statement-breakpoint
INSERT OR IGNORE INTO `role_permissions` (`role_id`, `permission_id`) SELECT `id`, 'comments:moderate' FROM `roles` WHERE `id` IN ('super-admin', 'admin', 'editor');--> statement-breakpoint
INSERT OR IGNORE INTO `role_permissions` (`role_id`, `permission_id`) SELECT `id`, 'forms:manage' FROM `roles` WHERE `id` IN ('super-admin', 'admin', 'editor');
