-- Per-post/page embed override (null = follow the global setting). Owner default: click-to-load on.
ALTER TABLE `posts` ADD `embeds_click_to_load` boolean;
