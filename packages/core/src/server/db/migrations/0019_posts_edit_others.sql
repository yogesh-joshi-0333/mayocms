INSERT OR IGNORE INTO `permissions` (`id`, `description`) VALUES ('posts:edit-others', 'Edit, publish-manage and see every user''s posts, not just your own');--> statement-breakpoint
INSERT OR IGNORE INTO `role_permissions` (`role_id`, `permission_id`) SELECT `id`, 'posts:edit-others' FROM `roles` WHERE `id` IN ('super-admin', 'admin', 'editor');
