-- Schema parity: notifications.body, plugin_health.crashes and
-- media_usage.label were NOT NULL with no default here while SQLite and
-- PostgreSQL default them ('' / '[]' / ''), so an insert omitting them
-- failed only on MySQL. TEXT defaults use expression syntax, as in the
-- baseline. site_settings.is_public defaulted to true here and on SQLite
-- but false on PostgreSQL; a setting inserted without the flag must not
-- become public by accident, so every engine now defaults to false.
ALTER TABLE `notifications` MODIFY `body` longtext NOT NULL DEFAULT ('');--> statement-breakpoint
ALTER TABLE `plugin_health` MODIFY `crashes` longtext NOT NULL DEFAULT ('[]');--> statement-breakpoint
ALTER TABLE `media_usage` MODIFY `label` longtext NOT NULL DEFAULT ('');--> statement-breakpoint
ALTER TABLE `site_settings` MODIFY `is_public` boolean NOT NULL DEFAULT false;
