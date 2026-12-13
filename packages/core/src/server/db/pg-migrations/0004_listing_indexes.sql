CREATE INDEX "idx_posts_type_status_created" ON "posts" ("post_type_slug","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_posts_type_created" ON "posts" ("post_type_slug","created_at");--> statement-breakpoint
CREATE INDEX "idx_posts_status_order" ON "posts" ("status","is_sticky","published_at","created_at");--> statement-breakpoint
CREATE INDEX "idx_posts_type_status_order" ON "posts" ("post_type_slug","status","is_sticky","published_at","created_at");
