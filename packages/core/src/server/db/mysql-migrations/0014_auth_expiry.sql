-- Application passwords may expire (null = never); sessions record last use for the idle timeout.
ALTER TABLE `application_passwords` ADD `expires_at` varchar(255);--> statement-breakpoint
ALTER TABLE `sessions` ADD `last_seen_at` varchar(255);
