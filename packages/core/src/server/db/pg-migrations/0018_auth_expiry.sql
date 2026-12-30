-- Application passwords may expire (null = never); sessions record last use for the idle timeout.
ALTER TABLE "application_passwords" ADD COLUMN "expires_at" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "last_seen_at" text;
