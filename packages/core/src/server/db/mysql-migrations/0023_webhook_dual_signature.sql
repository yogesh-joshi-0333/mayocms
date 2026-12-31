-- Webhook dual-signature rotation (task 146). Provisional: renumber after 0018-0022 merge.
ALTER TABLE `webhooks` ADD `previous_secret` longtext;--> statement-breakpoint
ALTER TABLE `webhooks` ADD `previous_secret_expires_at` varchar(255);
