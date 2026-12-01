ALTER TABLE `password_reset_tokens` ADD `purpose` text DEFAULT 'password_reset' NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `visibility` text DEFAULT 'public' NOT NULL;