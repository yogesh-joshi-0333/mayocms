-- Webhook dual-signature rotation (task 146): the previous signing secret
-- keeps signing (second header) for 24 hours after a rotation.
-- Provisional number: renumber after 0032-0036 merge (next free after 0036).
ALTER TABLE `webhooks` ADD `previous_secret` text;--> statement-breakpoint
ALTER TABLE `webhooks` ADD `previous_secret_expires_at` text;
