-- posts.parent_id becomes a real foreign key (task 61): ON DELETE SET NULL is
-- the backstop for the app-level re-parenting on delete, so a missed path can
-- never leave a child pointing at a post that is gone. Orphan and self
-- parents left by older versions are cleared first; the posts themselves stay.
UPDATE "posts" SET "parent_id" = NULL WHERE "parent_id" IS NOT NULL AND ("parent_id" = "id" OR "parent_id" NOT IN (SELECT "id" FROM "posts"));--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_parent_id_posts_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_posts_parent" ON "posts" ("parent_id");
