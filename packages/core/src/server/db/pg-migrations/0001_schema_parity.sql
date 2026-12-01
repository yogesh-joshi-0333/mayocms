ALTER TABLE "users" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_post_types" ADD COLUMN "menu_position" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_post_types" ADD COLUMN "supports_editor" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_post_types" ADD COLUMN "supports_thumbnail" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_post_types" ADD COLUMN "supports_excerpt" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_post_types" ADD COLUMN "supports_custom_fields" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "wp_id" integer;--> statement-breakpoint
ALTER TABLE "post_revisions" RENAME COLUMN "edited_by" TO "author_id";--> statement-breakpoint
ALTER TABLE "forms" RENAME COLUMN "title" TO "name";--> statement-breakpoint
ALTER TABLE "forms" DROP COLUMN "submit_label";--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "notify_email" text;--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "updated_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL;--> statement-breakpoint
ALTER TABLE "menus" DROP CONSTRAINT IF EXISTS "menus_location_unique";--> statement-breakpoint
ALTER TABLE "menus" ALTER COLUMN "location" SET DEFAULT 'none';--> statement-breakpoint
ALTER TABLE "menus" ADD COLUMN "slug" text NOT NULL;--> statement-breakpoint
ALTER TABLE "menus" ADD CONSTRAINT "menus_slug_unique" UNIQUE("slug");--> statement-breakpoint
ALTER TABLE "application_passwords" RENAME COLUMN "password_hash" TO "token_hash";--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "visibility" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "og_image" text;--> statement-breakpoint
ALTER TABLE "password_reset_tokens" ADD COLUMN "purpose" text DEFAULT 'password_reset' NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "redirects" (
	"id" text PRIMARY KEY NOT NULL,
	"from_path" text NOT NULL,
	"to_url" text NOT NULL,
	"status_code" integer DEFAULT 301 NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "redirects_from_path_unique" UNIQUE("from_path")
);
