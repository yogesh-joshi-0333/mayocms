-- Regex redirects (task 118): the source is an anchored pattern and the target may reuse captures.
ALTER TABLE `redirects` ADD `is_regex` boolean DEFAULT false NOT NULL;
