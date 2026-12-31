-- Manual (drag) order (task 61): lower menu_order shows first within a
-- post type / taxonomy and parent. Existing rows keep 0 and fall back to
-- the name/title tiebreak until they are reordered once.
ALTER TABLE "posts" ADD COLUMN "menu_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "menu_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_posts_type_parent_order" ON "posts" ("post_type_slug","parent_id","menu_order");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_terms_tax_parent_order" ON "terms" ("taxonomy_slug","parent_id","menu_order");
