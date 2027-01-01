/**
 * @module db/mysql-schema.ts
 * @description MySQL 8.0+ / MariaDB 10.6+ Drizzle schema mirroring Mayo's SQLite schema
 * (`DATABASE_CLIENT=mysql`). Same tables, columns and JS keys as `schema.ts`.
 *
 * Column rule: anything that is a key, referenced or indexed is `varchar` (MySQL cannot index
 * TEXT without a prefix); free text and JSON are `longtext`. The FULLTEXT index used by search
 * lives in `mysql-migrations` only (Drizzle has no FULLTEXT builder).
 */

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  int,
  longtext,
  mysqlTable,
  primaryKey,
  uniqueIndex,
  varchar,
  type AnyMySqlColumn,
} from 'drizzle-orm/mysql-core';

const id = (name: string) => varchar(name, { length: 255 });
const str = (name: string) => varchar(name, { length: 255 });
const createdAt = () => str('created_at').notNull().default(sql`(UTC_TIMESTAMP())`);
const updatedAt = () => str('updated_at').notNull().default(sql`(UTC_TIMESTAMP())`);

export const myRoles = mysqlTable('roles', {
  id: id('id').primaryKey(),
  name: longtext('name').notNull(),
  description: longtext('description'),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: createdAt(),
});

export const myPermissions = mysqlTable('permissions', {
  id: id('id').primaryKey(),
  description: longtext('description').notNull(),
});

export const myRolePermissions = mysqlTable(
  'role_permissions',
  {
    roleId: id('role_id')
      .notNull()
      .references(() => myRoles.id, { onDelete: 'cascade' }),
    permissionId: id('permission_id')
      .notNull()
      .references(() => myPermissions.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })]
);

export const myUsers = mysqlTable(
  'users',
  {
    id: id('id').primaryKey(),
    wpId: int('wp_id').autoincrement(), // mysql-migrations/0001
    username: str('username').notNull().unique(),
    email: str('email').notNull().unique(),
    passwordHash: longtext('password_hash').notNull(),
    displayName: longtext('display_name').notNull(),
    avatarUrl: longtext('avatar_url'),
    roleId: id('role_id')
      .notNull()
      .references(() => myRoles.id, { onDelete: 'restrict' }),
    status: str('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('idx_users_role').on(table.roleId), uniqueIndex('idx_users_wp_id').on(table.wpId)]
);

export const mySessions = mysqlTable(
  'sessions',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'cascade' }),
    ipAddress: longtext('ip_address'),
    userAgent: longtext('user_agent'),
    expiresAt: str('expires_at').notNull(),
    lastSeenAt: str('last_seen_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

export const mySiteSettings = mysqlTable('site_settings', {
  key: id('key').primaryKey(),
  value: longtext('value').notNull(),
  isPublic: boolean('is_public').notNull().default(false),
  updatedAt: updatedAt(),
});

export const myCustomPostTypes = mysqlTable('custom_post_types', {
  id: id('id').primaryKey(),
  slug: str('slug').notNull().unique(),
  singularName: longtext('singular_name').notNull(),
  pluralName: longtext('plural_name').notNull(),
  description: longtext('description'),
  icon: str('icon').notNull().default('file-text'),
  hasArchive: boolean('has_archive').notNull().default(true),
  menuPosition: int('menu_position').notNull().default(20),
  supportsEditor: boolean('supports_editor').notNull().default(true),
  supportsThumbnail: boolean('supports_thumbnail').notNull().default(true),
  supportsExcerpt: boolean('supports_excerpt').notNull().default(true),
  supportsCustomFields: boolean('supports_custom_fields').notNull().default(true),
  createdAt: createdAt(),
});

export const myCustomFieldDefinitions = mysqlTable(
  'custom_field_definitions',
  {
    id: id('id').primaryKey(),
    postTypeId: id('post_type_id')
      .notNull()
      .references(() => myCustomPostTypes.id, { onDelete: 'cascade' }),
    fieldKey: str('field_key').notNull(),
    fieldLabel: longtext('field_label').notNull(),
    fieldType: str('field_type').notNull(),
    isRequired: boolean('is_required').notNull().default(false),
    optionsJson: longtext('options_json'),
    defaultValue: longtext('default_value'),
    sortOrder: int('sort_order').notNull().default(0),
  },
  (table) => [uniqueIndex('uq_cfd_post_type_key').on(table.postTypeId, table.fieldKey)]
);

export const myMediaAssets = mysqlTable(
  'media_assets',
  {
    id: id('id').primaryKey(),
    wpId: int('wp_id').autoincrement(), // mysql-migrations/0001
    fileName: longtext('file_name').notNull(),
    originalName: longtext('original_name').notNull(),
    mimeType: str('mime_type').notNull(),
    fileSize: bigint('file_size', { mode: 'number' }).notNull(),
    width: int('width'),
    height: int('height'),
    altText: longtext('alt_text'),
    variantsJson: longtext('variants_json'),
    uploadedBy: id('uploaded_by')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'restrict' }),
    folderId: id('folder_id'),
    /** When the file was moved to the trash (mysql-migrations/0017); null = in the library. */
    deletedAt: str('deleted_at'),
    createdAt: createdAt(),
  },
  (table) => [index('idx_media_uploaded_by').on(table.uploadedBy), uniqueIndex('idx_media_assets_wp_id').on(table.wpId), index('idx_media_deleted_at').on(table.deletedAt)]
);

export const myMediaFolders = mysqlTable('media_folders', {
  id: id('id').primaryKey(),
  name: str('name').notNull(),
  parentId: id('parent_id'),
  createdAt: createdAt(),
});

export const myPosts = mysqlTable(
  'posts',
  {
    id: id('id').primaryKey(),
    wpId: int('wp_id').autoincrement(), // mysql-migrations/0001
    postTypeSlug: str('post_type_slug')
      .notNull()
      .references(() => myCustomPostTypes.slug, { onDelete: 'cascade' }),
    title: longtext('title').notNull(),
    slug: str('slug').notNull(),
    excerpt: longtext('excerpt'),
    contentBlocks: longtext('content_blocks').notNull(),
    featuredImageId: id('featured_image_id').references(() => myMediaAssets.id, { onDelete: 'set null' }),
    authorId: id('author_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'restrict' }),
    status: str('status').notNull().default('draft'),
    visibility: str('visibility').notNull().default('public'),
    postPasswordHash: longtext('post_password_hash'),
    isSticky: boolean('is_sticky').notNull().default(false),
    /** Manual (drag) order within the post type and parent; lower shows first. */
    menuOrder: int('menu_order').notNull().default(0),
    /** Per-post/page embed override: null = follow the global embeds_click_to_load setting. */
    embedsClickToLoad: boolean('embeds_click_to_load'),
    publishedAt: str('published_at'),
    seoTitle: longtext('seo_title'),
    seoDescription: longtext('seo_description'),
    ogImage: longtext('og_image'),
    canonicalUrl: longtext('canonical_url'),
    seoRobots: str('seo_robots'),
    parentId: id('parent_id'),
    locale: str('locale').notNull().default('en'),
    translationGroupId: id('translation_group_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('uq_posts_type_slug').on(table.postTypeSlug, table.slug),
    uniqueIndex('idx_posts_wp_id').on(table.wpId),
    index('idx_posts_status').on(table.status),
    // Listings: by type and status (REST, admin), and by the public order (home, sitemap, archives).
    index('idx_posts_type_status_created').on(table.postTypeSlug, table.status, table.createdAt),
    index('idx_posts_type_created').on(table.postTypeSlug, table.createdAt),
    index('idx_posts_status_order').on(table.status, table.isSticky, table.publishedAt, table.createdAt),
    // MySQL keys hold 3072 bytes, so this one stops before created_at.
    index('idx_posts_type_status_order').on(table.postTypeSlug, table.status, table.isSticky, table.publishedAt),
    index('idx_posts_author').on(table.authorId),
    index('idx_posts_published_at').on(table.publishedAt),
    index('idx_posts_locale').on(table.locale),
    index('idx_posts_translation_group').on(table.translationGroupId),
    index('idx_posts_parent').on(table.parentId),
    index('idx_posts_type_parent_order').on(table.postTypeSlug, table.parentId, table.menuOrder),
  ]
);

export const myPostCustomFields = mysqlTable(
  'post_custom_fields',
  {
    postId: id('post_id')
      .notNull()
      .references(() => myPosts.id, { onDelete: 'cascade' }),
    fieldDefinitionId: id('field_definition_id')
      .notNull()
      .references(() => myCustomFieldDefinitions.id, { onDelete: 'cascade' }),
    fieldValue: longtext('field_value'),
  },
  (table) => [primaryKey({ columns: [table.postId, table.fieldDefinitionId] })]
);

export const myPostRevisions = mysqlTable(
  'post_revisions',
  {
    id: id('id').primaryKey(),
    postId: id('post_id')
      .notNull()
      .references(() => myPosts.id, { onDelete: 'cascade' }),
    authorId: id('author_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'restrict' }),
    title: longtext('title').notNull(),
    contentBlocks: longtext('content_blocks').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('idx_revisions_post_id').on(table.postId)]
);

export const myPlugins = mysqlTable('plugins', {
  slug: id('slug').primaryKey(),
  name: longtext('name').notNull(),
  version: str('version').notNull(),
  isActive: boolean('is_active').notNull().default(false),
  configJson: longtext('config_json'),
  installedAt: str('installed_at').notNull().default(sql`(UTC_TIMESTAMP())`),
});

export const myForms = mysqlTable('forms', {
  id: id('id').primaryKey(),
  name: longtext('name').notNull(),
  slug: str('slug').notNull().unique(),
  fieldsJson: longtext('fields_json').notNull(),
  notifyEmail: longtext('notify_email'),
  successMessage: longtext('success_message').notNull().default('Thank you! Your message has been received.'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const myFormSubmissions = mysqlTable(
  'form_submissions',
  {
    id: id('id').primaryKey(),
    formId: id('form_id')
      .notNull()
      .references(() => myForms.id, { onDelete: 'cascade' }),
    dataJson: longtext('data_json').notNull(),
    ipAddress: longtext('ip_address'),
    createdAt: createdAt(),
  },
  (table) => [index('idx_form_submissions_form_id').on(table.formId)]
);

export const myTaxonomies = mysqlTable('taxonomies', {
  id: id('id').primaryKey(),
  slug: str('slug').notNull().unique(),
  name: longtext('name').notNull(),
  hierarchical: boolean('hierarchical').notNull().default(false),
  createdAt: createdAt(),
});

export const myTerms = mysqlTable(
  'terms',
  {
    id: id('id').primaryKey(),
    wpId: int('wp_id').autoincrement(), // mysql-migrations/0001
    taxonomySlug: str('taxonomy_slug')
      .notNull()
      .references(() => myTaxonomies.slug, { onDelete: 'cascade' }),
    name: longtext('name').notNull(),
    slug: str('slug').notNull(),
    description: longtext('description'),
    seoTitle: longtext('seo_title'),
    seoDescription: longtext('seo_description'),
    canonicalUrl: longtext('canonical_url'),
    seoRobots: str('seo_robots'),
    parentId: id('parent_id'),
    /** Manual (drag) order within the taxonomy and parent; lower shows first. */
    menuOrder: int('menu_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('uq_terms_tax_slug').on(table.taxonomySlug, table.slug),
    index('idx_terms_tax_parent_order').on(table.taxonomySlug, table.parentId, table.menuOrder),
    uniqueIndex('idx_terms_wp_id').on(table.wpId),
  ]
);

export const myPostTerms = mysqlTable(
  'post_terms',
  {
    postId: id('post_id')
      .notNull()
      .references(() => myPosts.id, { onDelete: 'cascade' }),
    termId: id('term_id')
      .notNull()
      .references(() => myTerms.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.postId, table.termId] }), index('idx_post_terms_term').on(table.termId)]
);

export const myComments = mysqlTable(
  'comments',
  {
    id: id('id').primaryKey(),
    postId: id('post_id')
      .notNull()
      .references(() => myPosts.id, { onDelete: 'cascade' }),
    authorName: longtext('author_name').notNull(),
    authorEmail: longtext('author_email').notNull(),
    userId: id('user_id').references(() => myUsers.id, { onDelete: 'set null' }),
    content: longtext('content').notNull(),
    status: str('status').notNull().default('pending'),
    parentId: id('parent_id'),
    ipAddress: longtext('ip_address'),
    createdAt: createdAt(),
  },
  (table) => [index('idx_comments_post_id').on(table.postId), index('idx_comments_status').on(table.status)]
);

export const myMenus = mysqlTable('menus', {
  id: id('id').primaryKey(),
  name: longtext('name').notNull(),
  slug: str('slug').notNull().unique(),
  location: str('location').notNull().default('none'),
  itemsJson: longtext('items_json').notNull(),
  updatedAt: updatedAt(),
});

export const myApplicationPasswords = mysqlTable(
  'application_passwords',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'cascade' }),
    name: longtext('name').notNull(),
    tokenHash: str('token_hash').notNull(),
    kind: str('kind').notNull().default('app-password'),
    scopesJson: longtext('scopes_json'),
    expiresAt: str('expires_at'),
    lastUsedAt: str('last_used_at'),
    lastUsedIp: str('last_used_ip'),
    createdAt: createdAt(),
  },
  (table) => [index('idx_app_passwords_user').on(table.userId), index('idx_app_passwords_token_hash').on(table.tokenHash)]
);

export const myPasskeys = mysqlTable(
  'passkeys',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'cascade' }),
    // WebAuthn credential ids can be up to 1023 bytes (base64url ~1364 chars); 768 is the utf8mb4 index limit.
    credentialId: varchar('credential_id', { length: 768 }).notNull().unique(),
    publicKeySpki: longtext('public_key_spki').notNull(),
    algorithm: int('algorithm').notNull().default(-7),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    name: longtext('name').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('idx_passkeys_user').on(table.userId)]
);

export const myWpIdSequences = mysqlTable('wp_id_sequences', {
  entity: id('entity').primaryKey(),
  lastId: int('last_id').notNull().default(0),
});

export const myBackgroundJobs = mysqlTable(
  'background_jobs',
  {
    id: id('id').primaryKey(),
    type: str('type').notNull(),
    payloadJson: longtext('payload_json').notNull(),
    status: str('status').notNull().default('pending'),
    attempts: int('attempts').notNull().default(0),
    maxAttempts: int('max_attempts').notNull().default(3),
    runAt: str('run_at').notNull(),
    uniqueKey: str('unique_key'),
    priority: int('priority').notNull().default(0),
    queue: str('queue').notNull().default('default'),
    leaseToken: str('lease_token'),
    lockedAt: str('locked_at'),
    completedAt: str('completed_at'),
    lastError: longtext('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('idx_background_jobs_status_run_at').on(table.status, table.runAt),
    index('idx_background_jobs_queue_priority').on(table.queue, table.status, table.priority, table.runAt),
    index('idx_background_jobs_type').on(table.type),
    uniqueIndex('uq_background_jobs_unique_key').on(table.uniqueKey),
  ]
);

export const myWebhooks = mysqlTable('webhooks', {
  id: id('id').primaryKey(),
  name: longtext('name').notNull(),
  url: longtext('url').notNull(),
  eventsJson: longtext('events_json').notNull(),
  secret: longtext('secret').notNull(),
  previousSecret: longtext('previous_secret'),
  previousSecretExpiresAt: varchar('previous_secret_expires_at', { length: 255 }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const myWebhookDeliveries = mysqlTable(
  'webhook_deliveries',
  {
    id: id('id').primaryKey(),
    webhookId: id('webhook_id')
      .notNull()
      .references(() => myWebhooks.id, { onDelete: 'cascade' }),
    event: str('event').notNull(),
    payloadJson: longtext('payload_json').notNull(),
    status: str('status').notNull().default('pending'),
    responseStatus: int('response_status'),
    responseBody: longtext('response_body'),
    attempts: int('attempts').notNull().default(0),
    createdAt: createdAt(),
    deliveredAt: str('delivered_at'),
  },
  (table) => [
    index('idx_webhook_deliveries_webhook').on(table.webhookId),
    index('idx_webhook_deliveries_status').on(table.status),
  ]
);

export const myPasswordResetTokens = mysqlTable(
  'password_reset_tokens',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => myUsers.id, { onDelete: 'cascade' }),
    tokenHash: str('token_hash').notNull().unique(),
    purpose: str('purpose').notNull().default('password_reset'),
    expiresAt: str('expires_at').notNull(),
    usedAt: str('used_at'),
    createdAt: createdAt(),
  },
  (table) => [index('idx_password_reset_user').on(table.userId)]
);

export const myUserTotp = mysqlTable('user_totp', {
  userId: id('user_id')
    .primaryKey()
    .references(() => myUsers.id, { onDelete: 'cascade' }),
  secret: longtext('secret').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  lastUsedStep: bigint('last_used_step', { mode: 'number' }).notNull().default(0),
  recoveryCodes: longtext('recovery_codes'),
  createdAt: createdAt(),
});

export const myAuditLog = mysqlTable(
  'audit_log',
  {
    seq: bigint('seq', { mode: 'number' }).primaryKey().autoincrement(),
    at: varchar('at', { length: 64 }).notNull(),
    actorId: id('actor_id'),
    action: str('action').notNull(),
    targetType: str('target_type').notNull(),
    targetId: id('target_id'),
    details: longtext('details'),
    prevHash: varchar('prev_hash', { length: 64 }).notNull(),
    hash: varchar('hash', { length: 64 }).notNull(),
  },
  (table) => [index('idx_audit_log_at').on(table.at), index('idx_audit_log_target').on(table.targetType, table.targetId)]
);

/** Licence keys of paid marketplace items, sealed with MAYO_SECRET_KEY; see services/marketplace/licences.ts. */
export const myLicences = mysqlTable('licences', {
  id: varchar('id', { length: 255 }).primaryKey(),
  origin: varchar('origin', { length: 255 }).notNull(),
  site: varchar('site', { length: 255 }).notNull(),
  sealedKey: longtext('sealed_key').notNull(),
  updatedAt: varchar('updated_at', { length: 64 }).notNull(),
});

/** Theme and plugin folders of a site whose disk is not kept (MAYO_PACKAGES_STORE=db); see services/shared/kept-folders.ts. */
export const myKeptFolders = mysqlTable('kept_folders', {
  path: varchar('path', { length: 255 }).primaryKey(),
  mac: varchar('mac', { length: 64 }).notNull(),
  data: longtext('data').notNull(),
  updatedAt: varchar('updated_at', { length: 64 }).notNull(),
});

export const myRedirects = mysqlTable('redirects', {
  id: id('id').primaryKey(),
  fromPath: varchar('from_path', { length: 768 }).notNull().unique(),
  toUrl: longtext('to_url').notNull(),
  statusCode: int('status_code').notNull().default(301),
  isRegex: boolean('is_regex').notNull().default(false),
  hits: int('hits').notNull().default(0),
  createdAt: createdAt(),
});

export const myNotFoundLog = mysqlTable(
  'not_found_log',
  {
    path: varchar('path', { length: 768 }).primaryKey(),
    hits: int('hits').notNull().default(1),
    firstSeenAt: varchar('first_seen_at', { length: 64 }).notNull(),
    lastSeenAt: varchar('last_seen_at', { length: 64 }).notNull(),
  },
  (table) => [index('idx_not_found_log_hits').on(table.hits)]
);

export const myIdempotencyKeys = mysqlTable(
  'idempotency_keys',
  {
    id: id('id').primaryKey(),
    scope: str('scope').notNull(),
    method: varchar('method', { length: 16 }).notNull(),
    path: varchar('path', { length: 768 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    status: varchar('status', { length: 32 }).notNull().default('in_progress'),
    responseStatus: int('response_status'),
    responseBody: longtext('response_body'),
    responseContentType: str('response_content_type'),
    createdAt: varchar('created_at', { length: 64 }).notNull(),
    expiresAt: varchar('expires_at', { length: 64 }).notNull(),
  },
  (table) => [index('idx_idempotency_keys_expires_at').on(table.expiresAt), index('idx_idempotency_keys_scope').on(table.scope)]
);

/** Applied declarative plugin migration steps (task 135b); one row per plugin + step, never re-run. */
export const myPluginMigrations = mysqlTable(
  'plugin_migrations',
  {
    id: id('id').primaryKey(),
    pluginSlug: varchar('plugin_slug', { length: 191 }).notNull(),
    stepId: varchar('step_id', { length: 191 }).notNull(),
    pluginVersion: varchar('plugin_version', { length: 64 }).notNull(),
    checksum: varchar('checksum', { length: 64 }).notNull(),
    destructive: int('destructive').notNull().default(0),
    appliedAt: varchar('applied_at', { length: 64 }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_plugin_migrations_plugin_step').on(table.pluginSlug, table.stepId),
    index('idx_plugin_migrations_plugin').on(table.pluginSlug),
  ]
);

export const mySharedState = mysqlTable(
  'shared_state',
  {
    key: varchar('key', { length: 768 }).primaryKey(),
    value: longtext('value').notNull().default(''),
    count: int('count').notNull().default(0),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_shared_state_expires_at').on(table.expiresAt)]
);

export const myNotifications = mysqlTable(
  'notifications',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull(),
    category: varchar('category', { length: 64 }).notNull(),
    title: longtext('title').notNull(),
    body: longtext('body').notNull().default(''),
    link: longtext('link'),
    emailState: varchar('email_state', { length: 16 }).notNull().default('none'),
    readAt: varchar('read_at', { length: 64 }),
    createdAt: varchar('created_at', { length: 64 }).notNull(),
  },
  (table) => [
    index('idx_notifications_user_created').on(table.userId, table.createdAt),
    index('idx_notifications_user_read').on(table.userId, table.readAt),
    index('idx_notifications_email_state').on(table.emailState),
  ]
);

export const myNotificationPreferences = mysqlTable(
  'notification_preferences',
  {
    userId: id('user_id').notNull(),
    category: varchar('category', { length: 64 }).notNull(),
    inApp: boolean('in_app').notNull().default(true),
    emailMode: varchar('email_mode', { length: 16 }).notNull().default('instant'),
    updatedAt: varchar('updated_at', { length: 64 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.category] })]
);

export const myPluginHealth = mysqlTable(
  'plugin_health',
  {
    slug: varchar('slug', { length: 255 }).primaryKey(),
    failures: int('failures').notNull().default(0),
    lastFailureAt: varchar('last_failure_at', { length: 64 }),
    crashes: longtext('crashes').notNull().default('[]'),
    updatedAt: varchar('updated_at', { length: 64 }).notNull(),
  },
  (table) => [index('idx_plugin_health_last_failure_at').on(table.lastFailureAt)]
);

export const myMediaUsage = mysqlTable(
  'media_usage',
  {
    mediaId: id('media_id')
      .notNull()
      .references(() => myMediaAssets.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 }).notNull(),
    referrerId: varchar('referrer_id', { length: 191 }).notNull(),
    label: longtext('label').notNull().default(''),
    updatedAt: varchar('updated_at', { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.kind, table.referrerId] }),
    index('idx_media_usage_referrer').on(table.kind, table.referrerId),
  ]
);

// Model Builder DDL snapshots (mysql-migrations 0025); see schema.ts modelSnapshots.
export const myModelSnapshots = mysqlTable(
  'mayo_model_snapshots',
  {
    id: id('id').primaryKey(),
    model: varchar('model', { length: 191 }).notNull(),
    prevDefinition: longtext('prev_definition'),
    nextDefinition: longtext('next_definition'),
    rowsJson: longtext('rows_json'),
    rowCount: int('row_count').notNull().default(0),
    createdAt: varchar('created_at', { length: 64 }).notNull(),
    expiresAt: varchar('expires_at', { length: 64 }).notNull(),
    rolledBackAt: varchar('rolled_back_at', { length: 64 }),
  },
  (table) => [index('idx_model_snapshots_model').on(table.model)]
);
