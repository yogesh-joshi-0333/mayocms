/**
 * @module db/schema.ts
 * @description Core Drizzle ORM SQLite schema for mayo.
 * Covers authentication, RBAC (users, roles, permissions, role_permissions, sessions),
 * and platform site_settings.
 *
 * Related: TASK-103, architecture/database-design.md
 */

import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, primaryKey, index, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

// -----------------------------------------------------------------------------
// Roles & Permissions (RBAC)
// -----------------------------------------------------------------------------

export const roles = sqliteTable('roles', {
  id: text('id').primaryKey(), // e.g., 'super-admin', 'admin', 'editor', 'author', 'subscriber'
  name: text('name').notNull(),
  description: text('description'),
  isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const permissions = sqliteTable('permissions', {
  id: text('id').primaryKey(), // e.g., 'posts:create', 'users:delete', 'settings:manage'
  description: text('description').notNull(),
});

export const rolePermissions = sqliteTable(
  'role_permissions',
  {
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })]
);

// -----------------------------------------------------------------------------
// Users & Sessions
// -----------------------------------------------------------------------------

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(), // UUID v4
    wpId: integer('wp_id'),
    username: text('username').notNull().unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(), // Argon2id
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['active', 'suspended', 'pending'] })
      .notNull()
      .default('active'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_users_email').on(table.email),
    index('idx_users_role').on(table.roleId),
  ]
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(), // Secure random token
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: text('expires_at').notNull(), // ISO 8601 UTC
    lastSeenAt: text('last_seen_at'), // ISO 8601 UTC; idle timeout (SESSION_IDLE_TIMEOUT_HOURS)
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

// -----------------------------------------------------------------------------
// Global Site Settings (White-Label Branding & Config)
// -----------------------------------------------------------------------------

export const siteSettings = sqliteTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

// -----------------------------------------------------------------------------
// Custom Post Types & Custom Field Definitions (ACF Engine) — TASK-301
// -----------------------------------------------------------------------------

export const customPostTypes = sqliteTable(
  'custom_post_types',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    singularName: text('singular_name').notNull(),
    pluralName: text('plural_name').notNull(),
    description: text('description'),
    icon: text('icon').notNull().default('file-text'),
    hasArchive: integer('has_archive', { mode: 'boolean' }).notNull().default(true),
    menuPosition: integer('menu_position').notNull().default(20),
    supportsEditor: integer('supports_editor', { mode: 'boolean' }).notNull().default(true),
    supportsThumbnail: integer('supports_thumbnail', { mode: 'boolean' }).notNull().default(true),
    supportsExcerpt: integer('supports_excerpt', { mode: 'boolean' }).notNull().default(true),
    supportsCustomFields: integer('supports_custom_fields', { mode: 'boolean' })
      .notNull()
      .default(true),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_cpt_slug').on(table.slug)]
);

export const customFieldDefinitions = sqliteTable(
  'custom_field_definitions',
  {
    id: text('id').primaryKey(),
    postTypeId: text('post_type_id')
      .notNull()
      .references(() => customPostTypes.id, { onDelete: 'cascade' }),
    fieldKey: text('field_key').notNull(),
    fieldLabel: text('field_label').notNull(),
    fieldType: text('field_type', {
      enum: ['text', 'textarea', 'number', 'boolean', 'date', 'image', 'select', 'multiselect', 'relation', 'media', 'repeater', 'json'],
    }).notNull(),
    isRequired: integer('is_required', { mode: 'boolean' }).notNull().default(false),
    optionsJson: text('options_json'),
    defaultValue: text('default_value'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    index('idx_cfd_post_type').on(table.postTypeId),
    uniqueIndex('uq_cfd_post_type_key').on(table.postTypeId, table.fieldKey),
  ]
);

// -----------------------------------------------------------------------------
// Media Assets, Posts, Custom Field Values & Revisions
// -----------------------------------------------------------------------------

export const mediaAssets = sqliteTable(
  'media_assets',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    fileName: text('file_name').notNull(),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    altText: text('alt_text'),
    variantsJson: text('variants_json'),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** media_folders.id; null = the top level (migrations/0025). */
    folderId: text('folder_id'),
    /** When the file was moved to the trash (migrations/0031); null = in the library. Bytes stay until purge. */
    deletedAt: text('deleted_at'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_media_uploaded_by').on(table.uploadedBy), index('idx_media_folder').on(table.folderId), index('idx_media_deleted_at').on(table.deletedAt)]
);

export const mediaFolders = sqliteTable(
  'media_folders',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    parentId: text('parent_id'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_media_folders_parent').on(table.parentId)]
);

export const posts = sqliteTable(
  'posts',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    postTypeSlug: text('post_type_slug')
      .notNull()
      .references(() => customPostTypes.slug, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    excerpt: text('excerpt'),
    contentBlocks: text('content_blocks').notNull(),
    featuredImageId: text('featured_image_id').references(() => mediaAssets.id, {
      onDelete: 'set null',
    }),
    authorId: text('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status', {
      enum: ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'],
    })
      .notNull()
      .default('draft'),
    visibility: text('visibility', { enum: ['public', 'members', 'password'] })
      .notNull()
      .default('public'),
    postPasswordHash: text('post_password_hash'),
    isSticky: integer('is_sticky', { mode: 'boolean' }).notNull().default(false),
    /** Manual (drag) order within the post type and parent; lower shows first. */
    menuOrder: integer('menu_order').notNull().default(0),
    /** Per-post/page embed override: null = follow the global embeds_click_to_load setting. */
    embedsClickToLoad: integer('embeds_click_to_load', { mode: 'boolean' }),
    publishedAt: text('published_at'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ogImage: text('og_image'),
    /** Canonical override (task 116): absolute http(s) address or same-site path; null = own address. */
    canonicalUrl: text('canonical_url'),
    /** Per-post robots (task 116): closed set in shared/seo.ts; null = site default. */
    seoRobots: text('seo_robots'),
    parentId: text('parent_id'),
    locale: text('locale').notNull().default('en'),
    translationGroupId: text('translation_group_id'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('uq_posts_type_slug').on(table.postTypeSlug, table.slug),
    index('idx_posts_type_slug').on(table.postTypeSlug, table.slug),
    index('idx_posts_status').on(table.status),
    // Listings: by type and status (REST, admin), and by the public order (home, sitemap, archives).
    index('idx_posts_type_status_created').on(table.postTypeSlug, table.status, table.createdAt),
    index('idx_posts_type_created').on(table.postTypeSlug, table.createdAt),
    index('idx_posts_status_order').on(table.status, table.isSticky, table.publishedAt, table.createdAt),
    index('idx_posts_type_status_order').on(table.postTypeSlug, table.status, table.isSticky, table.publishedAt, table.createdAt),
    index('idx_posts_author').on(table.authorId),
    index('idx_posts_published_at').on(table.publishedAt),
    index('idx_posts_locale').on(table.locale),
    index('idx_posts_translation_group').on(table.translationGroupId),
    index('idx_posts_parent').on(table.parentId),
    index('idx_posts_type_parent_order').on(table.postTypeSlug, table.parentId, table.menuOrder),
  ]
);

export const postCustomFields = sqliteTable(
  'post_custom_fields',
  {
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    fieldDefinitionId: text('field_definition_id')
      .notNull()
      .references(() => customFieldDefinitions.id, { onDelete: 'cascade' }),
    fieldValue: text('field_value'),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.fieldDefinitionId] }),
    index('idx_pcf_post').on(table.postId),
  ]
);

export const postRevisions = sqliteTable(
  'post_revisions',
  {
    id: text('id').primaryKey(),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorId: text('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    contentBlocks: text('content_blocks').notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_revisions_post_id').on(table.postId)]
);

// -----------------------------------------------------------------------------
// Plugins & Form Builder Tables — Phase 6 (TASK-602, TASK-603)
// -----------------------------------------------------------------------------

export const plugins = sqliteTable('plugins', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
  configJson: text('config_json'),
  installedAt: text('installed_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const forms = sqliteTable('forms', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  fieldsJson: text('fields_json').notNull(), // JSON array of FormFieldConfig
  notifyEmail: text('notify_email'),
  successMessage: text('success_message')
    .notNull()
    .default('Thank you! Your message has been received.'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const formSubmissions = sqliteTable(
  'form_submissions',
  {
    id: text('id').primaryKey(),
    formId: text('form_id')
      .notNull()
      .references(() => forms.id, { onDelete: 'cascade' }),
    dataJson: text('data_json').notNull(),
    ipAddress: text('ip_address'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_form_submissions_form_id').on(table.formId)]
);

// -----------------------------------------------------------------------------
// WordPress Parity: Taxonomies (Categories/Tags), Comments & Menus — Phase 8
// -----------------------------------------------------------------------------

export const taxonomies = sqliteTable('taxonomies', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(), // e.g., 'category', 'post_tag'
  name: text('name').notNull(),
  hierarchical: integer('hierarchical', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const terms = sqliteTable(
  'terms',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    taxonomySlug: text('taxonomy_slug')
      .notNull()
      .references(() => taxonomies.slug, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    canonicalUrl: text('canonical_url'),
    seoRobots: text('seo_robots'),
    parentId: text('parent_id'),
    /** Manual (drag) order within the taxonomy and parent; lower shows first. */
    menuOrder: integer('menu_order').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('uq_terms_tax_slug').on(table.taxonomySlug, table.slug),
    index('idx_terms_taxonomy').on(table.taxonomySlug),
    index('idx_terms_tax_parent_order').on(table.taxonomySlug, table.parentId, table.menuOrder),
  ]
);

export const postTerms = sqliteTable(
  'post_terms',
  {
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    termId: text('term_id')
      .notNull()
      .references(() => terms.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.termId] }),
    index('idx_post_terms_term').on(table.termId),
  ]
);

export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorName: text('author_name').notNull(),
    authorEmail: text('author_email').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    content: text('content').notNull(),
    status: text('status', { enum: ['approved', 'pending', 'spam', 'trash'] })
      .notNull()
      .default('pending'),
    parentId: text('parent_id'),
    ipAddress: text('ip_address'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_comments_post_id').on(table.postId),
    index('idx_comments_status').on(table.status),
  ]
);

export const menus = sqliteTable('menus', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  location: text('location', { enum: ['header', 'footer', 'none'] })
    .notNull()
    .default('none'),
  itemsJson: text('items_json').notNull(), // JSON array of { id, label, url, target }
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const applicationPasswords = sqliteTable(
  'application_passwords',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(), // SHA-256 hex
    kind: text('kind').notNull().default('app-password'), // 'app-password' (Basic) | 'bearer' (mayo_pat_)
    scopesJson: text('scopes_json'), // JSON string[]; null = legacy unscoped (full owner permissions)
    expiresAt: text('expires_at'), // ISO 8601 UTC; null = never expires
    lastUsedAt: text('last_used_at'),
    lastUsedIp: text('last_used_ip'), // truncated, as sessions store it
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_app_passwords_user').on(table.userId), index('idx_app_passwords_token_hash').on(table.tokenHash)]
);

// -----------------------------------------------------------------------------
// Tamper-evident audit log (hash-chained; see services/audit/audit-chain.ts)
// -----------------------------------------------------------------------------

export const auditLog = sqliteTable(
  'audit_log',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    details: text('details'), // canonical JSON
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (table) => [index('idx_audit_log_at').on(table.at), index('idx_audit_log_target').on(table.targetType, table.targetId)]
);

/** Licence keys of paid marketplace items, sealed with MAYO_SECRET_KEY; see services/marketplace/licences.ts. */
export const licences = sqliteTable('licences', {
  id: text('id').primaryKey(), // kind:slug
  origin: text('origin').notNull(),
  site: text('site').notNull(),
  sealedKey: text('sealed_key').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** Theme and plugin folders of a site whose disk is not kept (MAYO_PACKAGES_STORE=db); see services/shared/kept-folders.ts. */
export const keptFolders = sqliteTable('kept_folders', {
  path: text('path').primaryKey(),
  mac: text('mac').notNull(),
  data: text('data').notNull(), // the folder as a base64 ZIP
  updatedAt: text('updated_at').notNull(),
});

// -----------------------------------------------------------------------------
// Passkeys (WebAuthn)
// -----------------------------------------------------------------------------

export const passkeys = sqliteTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKeySpki: text('public_key_spki').notNull(),
    algorithm: integer('algorithm').notNull().default(-7),
    counter: integer('counter').notNull().default(0),
    name: text('name').notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_passkeys_user').on(table.userId)]
);

export const wpIdSequences = sqliteTable('wp_id_sequences', {
  entity: text('entity').primaryKey(),
  lastId: integer('last_id').notNull().default(0),
});

export const backgroundJobs = sqliteTable(
  'background_jobs',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status', { enum: ['pending', 'running', 'completed', 'failed', 'dead'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAt: text('run_at').notNull(),
    uniqueKey: text('unique_key'),
    /** Higher runs first among due jobs (task 160); 0 = normal. */
    priority: integer('priority').notNull().default(0),
    /** Named queue (task 160); a drain may take one queue alone. */
    queue: text('queue').notNull().default('default'),
    leaseToken: text('lease_token'),
    lockedAt: text('locked_at'),
    completedAt: text('completed_at'),
    lastError: text('last_error'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_background_jobs_status_run_at').on(table.status, table.runAt),
    index('idx_background_jobs_queue_priority').on(table.queue, table.status, table.priority, table.runAt),
    index('idx_background_jobs_type').on(table.type),
    uniqueIndex('uq_background_jobs_unique_key').on(table.uniqueKey),
  ]
);

export const webhooks = sqliteTable('webhooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  eventsJson: text('events_json').notNull(),
  secret: text('secret').notNull(),
  previousSecret: text('previous_secret'),
  previousSecretExpiresAt: text('previous_secret_expires_at'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    webhookId: text('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status', { enum: ['pending', 'success', 'failed'] })
      .notNull()
      .default('pending'),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    deliveredAt: text('delivered_at'),
  },
  (table) => [
    index('idx_webhook_deliveries_webhook').on(table.webhookId),
    index('idx_webhook_deliveries_status').on(table.status),
  ]
);

// Type exports for consumers
export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;
export type Permission = typeof permissions.$inferSelect;
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type SiteSetting = typeof siteSettings.$inferSelect;
export type NewSiteSetting = typeof siteSettings.$inferInsert;
export type CustomPostTypeRow = typeof customPostTypes.$inferSelect;
export type CustomFieldDefinitionRow = typeof customFieldDefinitions.$inferSelect;
export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type PostCustomFieldRow = typeof postCustomFields.$inferSelect;
export type PostRevisionRow = typeof postRevisions.$inferSelect;
export type PluginRow = typeof plugins.$inferSelect;
export type FormRow = typeof forms.$inferSelect;
export type FormSubmissionRow = typeof formSubmissions.$inferSelect;

// -----------------------------------------------------------------------------
// Password reset tokens (one-time, hashed; see services/auth/password-reset.ts)
// -----------------------------------------------------------------------------

export const passwordResetTokens = sqliteTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 of the emailed token
    purpose: text('purpose', { enum: ['password_reset', 'email_verification'] })
      .notNull()
      .default('password_reset'),
    expiresAt: text('expires_at').notNull(), // ISO 8601 UTC
    usedAt: text('used_at'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_password_reset_user').on(table.userId)]
);

// -----------------------------------------------------------------------------
// Two-factor authentication (TOTP, RFC 6238); see services/auth/totp-service.ts
// -----------------------------------------------------------------------------

export const userTotp = sqliteTable('user_totp', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(), // base32; pending until enabled
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  lastUsedStep: integer('last_used_step').notNull().default(0), // replay protection
  recoveryCodes: text('recovery_codes'), // JSON array of sha256 hashes of unused recovery codes
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

// -----------------------------------------------------------------------------
// URL Redirects Manager (C21)
// -----------------------------------------------------------------------------

export const redirects = sqliteTable('redirects', {
  id: text('id').primaryKey(),
  fromPath: text('from_path').notNull().unique(),
  toUrl: text('to_url').notNull(),
  statusCode: integer('status_code').notNull().default(301),
  isRegex: integer('is_regex', { mode: 'boolean' }).notNull().default(false),
  hits: integer('hits').notNull().default(0),
  createdAt: text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

/** Public addresses that answered 404, counted, so the owner can redirect the ones people still ask for (#118). No IP or user agent is kept. */
export const notFoundLog = sqliteTable(
  'not_found_log',
  {
    path: text('path').primaryKey(),
    hits: integer('hits').notNull().default(1),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [index('idx_not_found_log_hits').on(table.hits)]
);

/** Stored answers for Idempotency-Key API writes (task 141); the key itself is only kept hashed in `id`. */
export const idempotencyKeys = sqliteTable(
  'idempotency_keys',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status', { enum: ['in_progress', 'completed'] }).notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    responseContentType: text('response_content_type'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [index('idx_idempotency_keys_expires_at').on(table.expiresAt), index('idx_idempotency_keys_scope').on(table.scope)]
);

/** Applied declarative plugin migration steps (task 135b); one row per plugin + step, never re-run. */
export const pluginMigrations = sqliteTable(
  'plugin_migrations',
  {
    id: text('id').primaryKey(),
    pluginSlug: text('plugin_slug').notNull(),
    stepId: text('step_id').notNull(),
    pluginVersion: text('plugin_version').notNull(),
    checksum: text('checksum').notNull(),
    destructive: integer('destructive').notNull().default(0),
    appliedAt: text('applied_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_plugin_migrations_plugin_step').on(table.pluginSlug, table.stepId),
    index('idx_plugin_migrations_plugin').on(table.pluginSlug),
  ]
);

// -----------------------------------------------------------------------------
// Shared state for running several servers on one database (B10, MAYO_SHARED_STATE=db):
// rate-limit windows, one-time challenges, the singleton-work lease and cache versions.
// See services/shared/shared-state.ts. expires_at is epoch milliseconds.
// -----------------------------------------------------------------------------

export const sharedState = sqliteTable(
  'shared_state',
  {
    key: text('key').primaryKey(),
    value: text('value').notNull().default(''),
    count: integer('count').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [index('idx_shared_state_expires_at').on(table.expiresAt)]
);

// ----------------------------------------------------------------------------
// Notification centre (tasks 79/80): one row per person per event for the
// admin bell, plus per-person, per-category preferences. email_state tracks
// the mail side: 'none' (in-app only), 'instant' is sent at once and stored
// as 'sent'/'failed', 'digest' waits for the digest job. No row is created
// when the person turned the category off in-app and by email.
// ----------------------------------------------------------------------------
export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    link: text('link'),
    emailState: text('email_state', { enum: ['none', 'digest', 'sent', 'failed'] }).notNull().default('none'),
    readAt: text('read_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_notifications_user_created').on(table.userId, table.createdAt),
    index('idx_notifications_user_read').on(table.userId, table.readAt),
    index('idx_notifications_email_state').on(table.emailState),
  ]
);

export const notificationPreferences = sqliteTable(
  'notification_preferences',
  {
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    inApp: integer('in_app', { mode: 'boolean' }).notNull().default(true),
    emailMode: text('email_mode', { enum: ['instant', 'digest', 'off'] }).notNull().default('instant'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.category] })]
);

// Plugin failure record (task 134): one row per plugin, replacing the single
// JSON value older builds kept in site_settings (imported on first read by
// services/plugins/plugin-health.ts). No FK: it outlives a keep-data uninstall.
export const pluginHealth = sqliteTable(
  'plugin_health',
  {
    slug: text('slug').primaryKey(),
    failures: integer('failures').notNull().default(0),
    lastFailureAt: text('last_failure_at'),
    crashes: text('crashes').notNull().default('[]'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_plugin_health_last_failure_at').on(table.lastFailureAt)]
);

// Media usage index (task 63): where each asset is referenced (post body,
// featured/SEO image, custom field, setting), rebuilt from content by
// services/media/media-usage.ts so the unused filter and delete guard read
// rows instead of rescanning every post. The scan stays authoritative: a
// lookup refreshes the asset's rows first, so a stale row can never block
// or allow a delete wrongly. Rows cascade away with the asset.
export const mediaUsage = sqliteTable(
  'media_usage',
  {
    mediaId: text('media_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['post', 'featured_image', 'seo_image', 'custom_field', 'setting', 'menu', 'term', 'avatar'] }).notNull(),
    referrerId: text('referrer_id').notNull(),
    label: text('label').notNull().default(''),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.kind, table.referrerId] }),
    index('idx_media_usage_referrer').on(table.kind, table.referrerId),
  ]
);

// Per-table snapshot taken before every Model Builder DDL change (migration
// 0039; services/schema/model-service.ts writes it with raw SQL and also
// creates it at runtime for databases that predate the migration). It is a
// core table here so db:switch, logical backups and site transfers copy it
// with everything else instead of silently dropping rollback history.
export const modelSnapshots = sqliteTable(
  'mayo_model_snapshots',
  {
    id: text('id').primaryKey(),
    model: text('model').notNull(),
    prevDefinition: text('prev_definition'),
    nextDefinition: text('next_definition'),
    rowsJson: text('rows_json'),
    rowCount: integer('row_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    rolledBackAt: text('rolled_back_at'),
  },
  (table) => [index('idx_model_snapshots_model').on(table.model)]
);
