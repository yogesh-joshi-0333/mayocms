-- Post body search: FULLTEXT needs a column, so MySQL keeps the text of the content blocks (every "text" string) in a
-- stored generated column (no triggers: they need SUPER with binary logging). Bad JSON gives NULL, never a failed save.
ALTER TABLE `posts` ADD COLUMN `content_text` longtext GENERATED ALWAYS AS (IF(JSON_VALID(`content_blocks`), JSON_UNQUOTE(JSON_EXTRACT(`content_blocks`, '$**.text')), NULL)) STORED;
--> statement-breakpoint
CREATE FULLTEXT INDEX `ft_posts_search` ON `posts` (`title`,`excerpt`,`content_text`);
--> statement-breakpoint
DROP INDEX `ft_posts_title_excerpt` ON `posts`;
