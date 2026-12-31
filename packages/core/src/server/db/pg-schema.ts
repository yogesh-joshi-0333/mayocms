/**
 * @module db/pg-schema.ts
 * @description PostgreSQL Drizzle ORM schema mirroring Mayo's SQLite schema
 * for larger multi-instance deployments (`DATABASE_CLIENT=postgres`).
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

export const pgRoles = pgTable('roles', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').notNull(),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgPermissions = pgTable('permissions', {
  id: text('id').primaryKey(),
  description: text('description').notNull(),
});

export const pgRolePermissions = pgTable(
  'role_permissions',
  {
    roleId: text('role_id')
      .notNull()
      .references(() => pgRoles.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => pgPermissions.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })]
);

export const pgUsers = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    username: text('username').notNull().unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    roleId: text('role_id')
      .notNull()
      .references(() => pgRoles.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['active', 'suspended', 'pending'] })
      .notNull()
      .default('active'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_pg_users_email').on(table.email),
    index('idx_pg_users_username').on(table.username),
    index('idx_pg_users_role').on(table.roleId),
  ]
);

export const pgSessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => pgUsers.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at').notNull(),
    lastSeenAt: text('last_seen_at'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('idx_pg_sessions_user').on(table.userId),
    index('idx_pg_sessions_expires').on(table.expiresAt),
  ]
);

export const pgSiteSettings = pgTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  isPublic: boolean('is_public').notNull().default(false),
  updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgCustomPostTypes = pgTable('custom_post_types', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  singularName: text('singular_name').notNull(),
  pluralName: text('plural_name').notNull(),
  description: text('description'),
  icon: text('icon').notNull().default('file-text'),
  isPublic: boolean('is_public').notNull().default(true),
  hasArchive: boolean('has_archive').notNull().default(true),
  menuPosition: integer('menu_position').notNull().default(20),
  supportsEditor: boolean('supports_editor').notNull().default(true),
  supportsThumbnail: boolean('supports_thumbnail').notNull().default(true),
  supportsExcerpt: boolean('supports_excerpt').notNull().default(true),
  supportsCustomFields: boolean('supports_custom_fields').notNull().default(true),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgCustomFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: text('id').primaryKey(),
    postTypeId: text('post_type_id')
      .notNull()
      .references(() => pgCustomPostTypes.id, { onDelete: 'cascade' }),
    fieldKey: text('field_key').notNull(),
    fieldLabel: text('field_label').notNull(),
    fieldType: text('field_type').notNull(),
    isRequired: boolean('is_required').notNull().default(false),
    optionsJson: text('options_json'),
    defaultValue: text('default_value'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    index('idx_pg_cfd_post_type').on(table.postTypeId),
    uniqueIndex('uq_pg_cfd_post_type_key').on(table.postTypeId, table.fieldKey),
  ]
);

export const pgMediaAssets = pgTable('media_assets', {
  id: text('id').primaryKey(),
  wpId: integer('wp_id'),
  fileName: text('file_name').notNull(),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  width: integer('width'),
  height: integer('height'),
  altText: text('alt_text'),
  variantsJson: text('variants_json').notNull(),
  uploadedBy: text('uploaded_by')
    .notNull()
    .references(() => pgUsers.id, { onDelete: 'restrict' }),
  folderId: text('folder_id'),
  /** When the file was moved to the trash (pg-migrations/0021); null = in the library. */
  deletedAt: text('deleted_at'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgMediaFolders = pgTable('media_folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  parentId: text('parent_id'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgPosts = pgTable(
  'posts',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    postTypeSlug: text('post_type_slug')
      .notNull()
      .references(() => pgCustomPostTypes.slug, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    excerpt: text('excerpt'),
    contentBlocks: text('content_blocks').notNull(),
    featuredImageId: text('featured_image_id').references(() => pgMediaAssets.id, {
      onDelete: 'set null',
    }),
    authorId: text('author_id')
      .notNull()
      .references(() => pgUsers.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('draft'),
    visibility: text('visibility').notNull().default('public'),
    postPasswordHash: text('post_password_hash'),
    isSticky: boolean('is_sticky').notNull().default(false),
    /** Manual (drag) order within the post type and parent; lower shows first. */
    menuOrder: integer('menu_order').notNull().default(0),
    /** Per-post/page embed override: null = follow the global embeds_click_to_load setting. */
    embedsClickToLoad: boolean('embeds_click_to_load'),
    publishedAt: text('published_at'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ogImage: text('og_image'),
    canonicalUrl: text('canonical_url'),
    seoRobots: text('seo_robots'),
    parentId: text('parent_id'),
    locale: text('locale').notNull().default('en'),
    translationGroupId: text('translation_group_id'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('uq_pg_posts_type_slug').on(table.postTypeSlug, table.slug),
    index('idx_pg_posts_status').on(table.status),
    index('idx_posts_author').on(table.authorId),
    index('idx_posts_type_status_created').on(table.postTypeSlug, table.status, table.createdAt),
    index('idx_posts_type_created').on(table.postTypeSlug, table.createdAt),
    index('idx_posts_status_order').on(table.status, table.isSticky, table.publishedAt, table.createdAt),
    index('idx_posts_type_status_order').on(table.postTypeSlug, table.status, table.isSticky, table.publishedAt, table.createdAt),
    index('idx_pg_posts_locale').on(table.locale),
    index('idx_posts_parent').on(table.parentId),
    index('idx_posts_type_parent_order').on(table.postTypeSlug, table.parentId, table.menuOrder),
  ]
);

export const pgPostCustomFields = pgTable(
  'post_custom_fields',
  {
    // Only PostgreSQL has this column (SQLite and MySQL key on post + field); services never set it.
    id: text('id').primaryKey().$defaultFn(() => randomUUID()),
    postId: text('post_id')
      .notNull()
      .references(() => pgPosts.id, { onDelete: 'cascade' }),
    fieldDefinitionId: text('field_definition_id')
      .notNull()
      .references(() => pgCustomFieldDefinitions.id, { onDelete: 'cascade' }),
    fieldValue: text('field_value'),
  },
  (table) => [uniqueIndex('uq_pg_pcf_post_field').on(table.postId, table.fieldDefinitionId)]
);

export const pgPostRevisions = pgTable('post_revisions', {
  id: text('id').primaryKey(),
  postId: text('post_id')
    .notNull()
    .references(() => pgPosts.id, { onDelete: 'cascade' }),
  authorId: text('author_id')
    .notNull()
    .references(() => pgUsers.id, { onDelete: 'restrict' }),
  title: text('title').notNull(),
  contentBlocks: text('content_blocks').notNull(),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index('idx_revisions_post_id').on(table.postId)]);

export const pgTaxonomies = pgTable('taxonomies', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  hierarchical: boolean('hierarchical').notNull().default(false),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgTerms = pgTable(
  'terms',
  {
    id: text('id').primaryKey(),
    wpId: integer('wp_id'),
    taxonomySlug: text('taxonomy_slug')
      .notNull()
      .references(() => pgTaxonomies.slug, { onDelete: 'cascade' }),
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
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('uq_pg_terms_tax_slug').on(table.taxonomySlug, table.slug),
    index('idx_terms_tax_parent_order').on(table.taxonomySlug, table.parentId, table.menuOrder),
  ]
);

export const pgPostTerms = pgTable(
  'post_terms',
  {
    postId: text('post_id')
      .notNull()
      .references(() => pgPosts.id, { onDelete: 'cascade' }),
    termId: text('term_id')
      .notNull()
      .references(() => pgTerms.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.postId, table.termId] })]
);

export const pgComments = pgTable('comments', {
  id: text('id').primaryKey(),
  postId: text('post_id')
    .notNull()
    .references(() => pgPosts.id, { onDelete: 'cascade' }),
  authorName: text('author_name').notNull(),
  authorEmail: text('author_email').notNull(),
  userId: text('user_id').references(() => pgUsers.id, { onDelete: 'set null' }),
  content: text('content').notNull(),
  status: text('status').notNull().default('pending'),
  parentId: text('parent_id'),
  ipAddress: text('ip_address'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index('idx_comments_post_id').on(table.postId), index('idx_comments_status').on(table.status)]);

export const pgMenus = pgTable('menus', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  location: text('location', { enum: ['header', 'footer', 'none'] })
    .notNull()
    .default('none'),
  itemsJson: text('items_json').notNull(),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgPlugins = pgTable('plugins', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  isActive: boolean('is_active').notNull().default(false),
  configJson: text('config_json').notNull(),
  installedAt: text('installed_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgForms = pgTable('forms', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  fieldsJson: text('fields_json').notNull(),
  notifyEmail: text('notify_email'),
  successMessage: text('success_message')
    .notNull()
    .default('Thank you! Your message has been received.'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgFormSubmissions = pgTable('form_submissions', {
  id: text('id').primaryKey(),
  formId: text('form_id')
    .notNull()
    .references(() => pgForms.id, { onDelete: 'cascade' }),
  dataJson: text('data_json').notNull(),
  ipAddress: text('ip_address'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgApplicationPasswords = pgTable('application_passwords', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => pgUsers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull(),
  kind: text('kind').notNull().default('app-password'),
  scopesJson: text('scopes_json'),
  expiresAt: text('expires_at'),
  lastUsedAt: text('last_used_at'),
  lastUsedIp: text('last_used_ip'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index('idx_app_passwords_token_hash').on(table.tokenHash)]);

export const pgPasskeys = pgTable('passkeys', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => pgUsers.id, { onDelete: 'cascade' }),
  credentialId: text('credential_id').notNull().unique(),
  publicKeySpki: text('public_key_spki').notNull(),
  algorithm: integer('algorithm').notNull().default(-7),
  counter: integer('counter').notNull().default(0),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgWpIdSequences = pgTable('wp_id_sequences', {
  entity: text('entity').primaryKey(),
  lastId: integer('last_id').notNull().default(0),
});

export const pgBackgroundJobs = pgTable('background_jobs', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  payloadJson: text('payload_json').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  runAt: text('run_at').notNull(),
  uniqueKey: text('unique_key'),
  priority: integer('priority').notNull().default(0),
  queue: text('queue').notNull().default('default'),
  leaseToken: text('lease_token'),
  lockedAt: text('locked_at'),
  completedAt: text('completed_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index('idx_background_jobs_status_run_at').on(table.status, table.runAt), index('idx_background_jobs_queue_priority').on(table.queue, table.status, table.priority, table.runAt), index('idx_background_jobs_type').on(table.type), uniqueIndex('uq_background_jobs_unique_key').on(table.uniqueKey)]);

export const pgWebhooks = pgTable('webhooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  eventsJson: text('events_json').notNull(),
  secret: text('secret').notNull(),
  previousSecret: text('previous_secret'),
  previousSecretExpiresAt: text('previous_secret_expires_at'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgWebhookDeliveries = pgTable('webhook_deliveries', {
  id: text('id').primaryKey(),
  webhookId: text('webhook_id')
    .notNull()
    .references(() => pgWebhooks.id, { onDelete: 'cascade' }),
  event: text('event').notNull(),
  payloadJson: text('payload_json').notNull(),
  status: text('status').notNull().default('pending'),
  responseStatus: integer('response_status'),
  responseBody: text('response_body'),
  attempts: integer('attempts').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  deliveredAt: text('delivered_at'),
});

export const pgPasswordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => pgUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    purpose: text('purpose').notNull().default('password_reset'),
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index('idx_password_reset_user').on(table.userId)]
);

export const pgUserTotp = pgTable('user_totp', {
  userId: text('user_id')
    .primaryKey()
    .references(() => pgUsers.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  lastUsedStep: integer('last_used_step').notNull().default(0),
  recoveryCodes: text('recovery_codes'),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgAuditLog = pgTable(
  'audit_log',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    at: text('at').notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    details: text('details'),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (table) => [index('idx_audit_log_at').on(table.at), index('idx_audit_log_target').on(table.targetType, table.targetId)]
);

/** Licence keys of paid marketplace items, sealed with MAYO_SECRET_KEY; see services/marketplace/licences.ts. */
export const pgLicences = pgTable('licences', {
  id: text('id').primaryKey(),
  origin: text('origin').notNull(),
  site: text('site').notNull(),
  sealedKey: text('sealed_key').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** Theme and plugin folders of a site whose disk is not kept (MAYO_PACKAGES_STORE=db); see services/shared/kept-folders.ts. */
export const pgKeptFolders = pgTable('kept_folders', {
  path: text('path').primaryKey(),
  mac: text('mac').notNull(),
  data: text('data').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const pgRedirects = pgTable('redirects', {
  id: text('id').primaryKey(),
  fromPath: text('from_path').notNull().unique(),
  toUrl: text('to_url').notNull(),
  statusCode: integer('status_code').notNull().default(301),
  isRegex: boolean('is_regex').notNull().default(false),
  hits: integer('hits').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const pgNotFoundLog = pgTable(
  'not_found_log',
  {
    path: text('path').primaryKey(),
    hits: integer('hits').notNull().default(1),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [index('idx_not_found_log_hits').on(table.hits)]
);

export const pgIdempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status').notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    responseContentType: text('response_content_type'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [index('idx_idempotency_keys_expires_at').on(table.expiresAt), index('idx_idempotency_keys_scope').on(table.scope)]
);

/** Applied declarative plugin migration steps (task 135b); one row per plugin + step, never re-run. */
export const pgPluginMigrations = pgTable(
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

export const pgSharedState = pgTable(
  'shared_state',
  {
    key: text('key').primaryKey(),
    value: text('value').notNull().default(''),
    count: integer('count').notNull().default(0),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_shared_state_expires_at').on(table.expiresAt)]
);

export const pgNotifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    link: text('link'),
    emailState: text('email_state').notNull().default('none'),
    readAt: text('read_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_notifications_user_created').on(table.userId, table.createdAt),
    index('idx_notifications_user_read').on(table.userId, table.readAt),
    index('idx_notifications_email_state').on(table.emailState),
  ]
);

export const pgNotificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: text('user_id').notNull(),
    category: text('category').notNull(),
    inApp: boolean('in_app').notNull().default(true),
    emailMode: text('email_mode').notNull().default('instant'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.category] })]
);

export const pgPluginHealth = pgTable(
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

export const pgMediaUsage = pgTable(
  'media_usage',
  {
    mediaId: text('media_id')
      .notNull()
      .references(() => pgMediaAssets.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    referrerId: text('referrer_id').notNull(),
    label: text('label').notNull().default(''),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.kind, table.referrerId] }),
    index('idx_media_usage_referrer').on(table.kind, table.referrerId),
  ]
);

// Model Builder DDL snapshots (pg-migrations 0029); see schema.ts modelSnapshots.
export const pgModelSnapshots = pgTable(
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
