-- Media usage index (task 63): where each asset is referenced, rebuilt from
-- content by the media usage service. The scan stays authoritative (a lookup
-- refreshes the asset's rows first); this table makes the unused filter and
-- "used in" answers row reads instead of full content rescans.
CREATE TABLE `media_usage` (
	`media_id` text NOT NULL REFERENCES `media_assets`(`id`) ON DELETE CASCADE,
	`kind` text NOT NULL,
	`referrer_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`media_id`, `kind`, `referrer_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_media_usage_referrer` ON `media_usage` (`kind`, `referrer_id`);
