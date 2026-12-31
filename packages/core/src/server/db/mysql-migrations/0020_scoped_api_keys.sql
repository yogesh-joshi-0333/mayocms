-- Scoped API keys / Bearer tokens: kind, scopes (null = legacy unscoped), last-used IP.
ALTER TABLE `application_passwords` ADD `kind` varchar(191) DEFAULT 'app-password' NOT NULL;--> statement-breakpoint
ALTER TABLE `application_passwords` ADD `scopes_json` longtext;--> statement-breakpoint
ALTER TABLE `application_passwords` ADD `last_used_ip` varchar(191);--> statement-breakpoint
CREATE INDEX `idx_app_passwords_token_hash` ON `application_passwords` (`token_hash`);
