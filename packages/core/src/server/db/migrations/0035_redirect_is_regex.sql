-- Regex redirects (task 118): the source is an anchored pattern and the target may reuse captures.
ALTER TABLE `redirects` ADD `is_regex` integer DEFAULT 0 NOT NULL;
