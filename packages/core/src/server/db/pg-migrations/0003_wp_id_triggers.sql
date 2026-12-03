-- WordPress-style integer ids (wp_id), as the SQLite triggers of migration 0007 do: backfill, then a trigger per table.
UPDATE "users" AS t SET "wp_id" = s.n FROM (SELECT "id", (SELECT COALESCE(MAX("wp_id"), 0) FROM "users") + ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS n FROM "users" WHERE "wp_id" IS NULL) AS s WHERE t."id" = s."id";
--> statement-breakpoint
INSERT INTO "wp_id_sequences" ("entity", "last_id") SELECT 'users', COALESCE(MAX("wp_id"), 0) FROM "users" ON CONFLICT ("entity") DO UPDATE SET "last_id" = GREATEST("wp_id_sequences"."last_id", EXCLUDED."last_id");
--> statement-breakpoint
UPDATE "media_assets" AS t SET "wp_id" = s.n FROM (SELECT "id", (SELECT COALESCE(MAX("wp_id"), 0) FROM "media_assets") + ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS n FROM "media_assets" WHERE "wp_id" IS NULL) AS s WHERE t."id" = s."id";
--> statement-breakpoint
INSERT INTO "wp_id_sequences" ("entity", "last_id") SELECT 'media_assets', COALESCE(MAX("wp_id"), 0) FROM "media_assets" ON CONFLICT ("entity") DO UPDATE SET "last_id" = GREATEST("wp_id_sequences"."last_id", EXCLUDED."last_id");
--> statement-breakpoint
UPDATE "posts" AS t SET "wp_id" = s.n FROM (SELECT "id", (SELECT COALESCE(MAX("wp_id"), 0) FROM "posts") + ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS n FROM "posts" WHERE "wp_id" IS NULL) AS s WHERE t."id" = s."id";
--> statement-breakpoint
INSERT INTO "wp_id_sequences" ("entity", "last_id") SELECT 'posts', COALESCE(MAX("wp_id"), 0) FROM "posts" ON CONFLICT ("entity") DO UPDATE SET "last_id" = GREATEST("wp_id_sequences"."last_id", EXCLUDED."last_id");
--> statement-breakpoint
UPDATE "terms" AS t SET "wp_id" = s.n FROM (SELECT "id", (SELECT COALESCE(MAX("wp_id"), 0) FROM "terms") + ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS n FROM "terms" WHERE "wp_id" IS NULL) AS s WHERE t."id" = s."id";
--> statement-breakpoint
INSERT INTO "wp_id_sequences" ("entity", "last_id") SELECT 'terms', COALESCE(MAX("wp_id"), 0) FROM "terms" ON CONFLICT ("entity") DO UPDATE SET "last_id" = GREATEST("wp_id_sequences"."last_id", EXCLUDED."last_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "mayo_assign_wp_id"() RETURNS trigger AS $$
BEGIN
  IF NEW."wp_id" IS NULL THEN
    INSERT INTO "wp_id_sequences" ("entity", "last_id") VALUES (TG_TABLE_NAME, 1)
    ON CONFLICT ("entity") DO UPDATE SET "last_id" = "wp_id_sequences"."last_id" + 1
    RETURNING "last_id" INTO NEW."wp_id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "trg_users_wp_id" BEFORE INSERT ON "users" FOR EACH ROW EXECUTE FUNCTION "mayo_assign_wp_id"();
--> statement-breakpoint
CREATE TRIGGER "trg_media_assets_wp_id" BEFORE INSERT ON "media_assets" FOR EACH ROW EXECUTE FUNCTION "mayo_assign_wp_id"();
--> statement-breakpoint
CREATE TRIGGER "trg_posts_wp_id" BEFORE INSERT ON "posts" FOR EACH ROW EXECUTE FUNCTION "mayo_assign_wp_id"();
--> statement-breakpoint
CREATE TRIGGER "trg_terms_wp_id" BEFORE INSERT ON "terms" FOR EACH ROW EXECUTE FUNCTION "mayo_assign_wp_id"();
