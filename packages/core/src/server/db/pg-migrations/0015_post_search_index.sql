-- Search index (DB-012 of the second audit): the search document of a post (title weighted highest, then excerpt, then the
-- body text) as one immutable function, and a GIN index on it for public, published posts. Search used to build the
-- vector of every post on each query; it now reads the index. The query in postgres-client.ts uses this same function.
CREATE OR REPLACE FUNCTION "mayo_post_search_doc"(title text, excerpt text, blocks text) RETURNS tsvector AS $$
  SELECT setweight(to_tsvector('english', coalesce(title, '')), 'A')
      || setweight(to_tsvector('english', coalesce(excerpt, '')), 'B')
      || setweight(to_tsvector('english', mayo_blocks_text(blocks)), 'C');
$$ LANGUAGE sql IMMUTABLE;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_posts_search" ON "posts" USING gin (mayo_post_search_doc(title, excerpt, content_blocks))
  WHERE status = 'published' AND visibility = 'public';
