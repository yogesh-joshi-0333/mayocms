-- Webhook dual-signature rotation (task 146). Provisional: renumber after 0022-0026 merge.
ALTER TABLE "webhooks" ADD COLUMN "previous_secret" text;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "previous_secret_expires_at" text;
