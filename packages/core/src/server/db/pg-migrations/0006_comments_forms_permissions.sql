INSERT INTO "permissions" ("id", "description") VALUES ('comments:moderate', 'Review, approve, edit and delete comments from everyone') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permissions" ("id", "description") VALUES ('forms:manage', 'Build forms and read everyone''s form submissions') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_id") SELECT "id", 'comments:moderate' FROM "roles" WHERE "id" IN ('super-admin', 'admin', 'editor') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_id") SELECT "id", 'forms:manage' FROM "roles" WHERE "id" IN ('super-admin', 'admin', 'editor') ON CONFLICT DO NOTHING;
