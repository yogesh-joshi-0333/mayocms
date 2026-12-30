/**
 * @module services/ai/builtin-tools.ts
 * @description Mayo's built-in AI tools, registered in the tool registry. Read tools return data;
 * write tools also describe their target (snapshot/preview/restore) so a call from an AI client can
 * become a reviewable proposal with a diff and an undo.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { mediaAssets, posts, redirects, siteSettings, taxonomies, terms } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { canMutatePost, canPublish, canSavePostStatus, checkStatusChange, PUBLISH_STATUSES } from '../content/content-rules.js';
import { lockedPostIds } from '../content/post-access.js';
import { archivePostRevision } from '../content/revision-service.js';
import { deletePostFromFts, searchPublished, syncPostToFts } from '../content/search-service.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { countRows, createModel, deleteModel, getModel, ModelInputSchema, type ModelDefinition } from '../schema/model-service.js';
import { SchemaError } from '../schema/schema-service.js';
import { createRedirect, deleteRedirect, RedirectError } from '../content/redirect-service.js';
import { runBrokenInternalLinks, runSeoAudit, runSiteSummary, runUnusedMedia } from './mcp-analysis.js';
import { runAccessibilityAudit } from './a11y-audit.js';
import { listAudit } from './ai-gateway.js';
import {
  canViewWholeSiteUser,
  defineTool,
  registerTool,
  ToolError,
  userHas,
  type AiTool,
  type ToolContext,
  type ToolTarget,
} from './tool-registry.js';
import { can } from '../auth/policy.js';

const POST_STATUSES = ['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'] as const;
type PostStatus = (typeof POST_STATUSES)[number];

const editorOnly = (ctx: ToolContext) => (canViewWholeSiteUser(ctx.user) ? null : 'Forbidden: editor access required.');
const isManager = (ctx: ToolContext) => can(ctx.user, 'posts:edit-others');
const anyJson = z.unknown();
const emptyInput = z.object({}).passthrough();

const postRow = z.object({ id: z.string(), title: z.string(), status: z.string() }).passthrough();

// ---------------------------------------------------------------------------------------------
// Read tools

const listPosts = defineTool({
  name: 'list_posts',
  description: 'List posts or pages in Mayo.',
  kind: 'read',
  permission: null,
  siteContent: true,
  input: z.object({
    postType: z.string().default('post'),
    status: z.string().default('published'),
    limit: z.coerce.number().default(20),
  }),
  inputSchema: {
    type: 'object',
    properties: {
      postType: { type: 'string', default: 'post' },
      status: { type: 'string', default: 'published' },
      limit: { type: 'number', default: 20 },
    },
  },
  output: z.array(postRow),
  async run(ctx, args) {
    const status = args.status as PostStatus;
    const canManageAll = isManager(ctx);
    if (status !== 'published' && !canManageAll && !userHas(ctx.user, 'posts:create')) {
      throw new ToolError('FORBIDDEN', 'Forbidden: insufficient permissions to list non-published content', 403);
    }
    const limit = Math.min(Math.max(args.limit, 1), 100);
    const whereClause =
      status !== 'published' && !canManageAll
        ? and(eq(posts.postTypeSlug, args.postType), eq(posts.status, status), eq(posts.authorId, ctx.user.id))
        : and(eq(posts.postTypeSlug, args.postType), eq(posts.status, status));
    return execAll(
      ctx.db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          status: posts.status,
          publishedAt: posts.publishedAt,
          updatedAt: posts.updatedAt,
        })
        .from(posts)
        .where(whereClause)
        .orderBy(desc(posts.updatedAt))
        .limit(limit)
    );
  },
});

const getPost = defineTool({
  name: 'get_post',
  description: 'Get a single post or page by ID or slug.',
  kind: 'read',
  permission: null,
  siteContent: true,
  input: z.object({ postType: z.string().default('post'), idOrSlug: z.coerce.string().default('') }),
  inputSchema: {
    type: 'object',
    required: ['idOrSlug'],
    properties: { postType: { type: 'string', default: 'post' }, idOrSlug: { type: 'string' } },
  },
  output: postRow.nullable(),
  async run(ctx, args) {
    const row = await execGet(
      ctx.db
        .select()
        .from(posts)
        .where(and(eq(posts.postTypeSlug, args.postType), or(eq(posts.id, args.idOrSlug), eq(posts.slug, args.idOrSlug))))
    );
    if (
      row &&
      row.status !== 'published' &&
      !isManager(ctx) &&
      !(userHas(ctx.user, 'posts:create') && row.authorId === ctx.user.id)
    ) {
      throw new ToolError('FORBIDDEN', 'Forbidden: insufficient permissions to read non-published content', 403);
    }
    if (!row) return null;
    // Members-only and level-restricted posts: the same rule as the content API.
    const locked = (await lockedPostIds([row], ctx.user)).has(row.id);
    return { ...row, contentBlocks: locked ? [] : (JSON.parse(row.contentBlocks) as unknown[]), locked };
  },
});

const listMedia = defineTool({
  name: 'list_media',
  description: 'List uploaded media assets.',
  kind: 'read',
  permission: 'media:upload',
  siteContent: true,
  deny: (ctx) => (userHas(ctx.user, 'media:upload') ? null : 'Forbidden: media:upload required.'),
  input: z.object({ limit: z.coerce.number().default(20) }),
  inputSchema: { type: 'object', properties: { limit: { type: 'number', default: 20 } } },
  output: z.array(z.object({ id: z.string() }).passthrough()),
  async run(ctx, args) {
    const limit = Math.min(Math.max(args.limit, 1), 100);
    return execAll(ctx.db.select().from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`).limit(limit));
  },
});

const getSiteSettings = defineTool({
  name: 'get_site_settings',
  description: 'Read public site settings (title, tagline, active theme, colors).',
  kind: 'read',
  permission: null,
  siteContent: true,
  input: emptyInput,
  inputSchema: { type: 'object', properties: {} },
  output: z.record(z.string(), z.string()),
  async run(ctx) {
    const rows = await execAll(ctx.db.select().from(siteSettings).where(eq(siteSettings.isPublic, true)));
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },
});

const analysis = (name: string, description: string, fn: (db: ToolContext['db']) => Promise<unknown>) =>
  defineTool({
    name,
    description,
    kind: 'read',
    permission: 'editor',
    siteContent: true,
    deny: editorOnly,
    input: emptyInput,
    inputSchema: { type: 'object', properties: {} },
    output: anyJson,
    run: (ctx) => fn(ctx.db),
  });

const accessibilityAudit = defineTool({
  name: 'accessibility_audit',
  description:
    'Read-only accessibility (WCAG 2.2) check of published content without a browser: image alt text, heading order, link and button names, table headers, frame titles, form labels, brand colour contrast and site language. Editors see every post, authors and contributors only their own.',
  kind: 'read',
  permission: 'posts:update',
  siteContent: true,
  deny: (ctx) => (canViewWholeSiteUser(ctx.user) || userHas(ctx.user, 'posts:update') ? null : 'Forbidden: posts:update required.'),
  input: z.object({ page: z.unknown().optional(), limit: z.unknown().optional() }),
  inputSchema: {
    type: 'object',
    properties: { page: { type: 'number', default: 1 }, limit: { type: 'number', default: 20, maximum: 100 } },
  },
  output: anyJson,
  run: (ctx, args) => runAccessibilityAudit(ctx.db, { id: ctx.user.id, wholeSite: canViewWholeSiteUser(ctx.user) }, args),
});

// ---------------------------------------------------------------------------------------------
// Write tools: posts

const POST_STATE = {
  id: posts.id,
  postTypeSlug: posts.postTypeSlug,
  title: posts.title,
  slug: posts.slug,
  excerpt: posts.excerpt,
  status: posts.status,
  publishedAt: posts.publishedAt,
  authorId: posts.authorId,
  updatedAt: posts.updatedAt,
};

async function postState(ctx: ToolContext, id: string): Promise<ToolTarget> {
  const row = await execGet(ctx.db.select(POST_STATE).from(posts).where(eq(posts.id, id)));
  return { target: `post:${id}`, state: row ? { ...row } : null };
}

function syncSearch(ctx: ToolContext, row: { id: string; postTypeSlug: string; slug: string; title: string; excerpt: string | null; contentBlocks: string; status: string; visibility: string }) {
  if (ctx.conn.dialect === 'sqlite') syncPostToFts(ctx.conn.sqlite!, row);
}

/** When a scheduled post goes live; stored as UTC ISO text, which is what the scheduler compares. */
const publishDate = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'publishedAt must be a date and time, e.g. 2030-01-31T09:00:00Z')
  .transform((v) => new Date(v).toISOString())
  .optional();
const publishDateSchema = { type: 'string', format: 'date-time', description: 'Required for status "scheduled": when to publish.' };

const createPostInput = z.object({
  postType: z.string().default('post'),
  title: z.coerce.string().default(''),
  slug: z.string().optional(),
  excerpt: z.string().optional(),
  status: z.enum(POST_STATUSES).default('draft'),
  contentText: z.string().optional(),
  publishedAt: publishDate,
});

function slugFor(args: z.output<typeof createPostInput>): string {
  return args.slug?.trim()
    ? args.slug.trim()
    : args.title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `post-${Date.now()}`;
}

const createPost = defineTool({
  name: 'create_post',
  risk: 'low',
  reversible: true,
  idempotent: false,
  description: 'Create a new post or page (requires posts:create).',
  kind: 'write',
  permission: 'posts:create',
  // Only a draft: publishing waits for a person, so injected text cannot put something live.
  lowRisk: (_ctx: ToolContext, args: { status: string }) => !PUBLISH_STATUSES.includes(args.status as never),
  input: createPostInput,
  inputSchema: {
    type: 'object',
    required: ['title'],
    properties: {
      postType: { type: 'string', default: 'post' },
      title: { type: 'string' },
      slug: { type: 'string' },
      excerpt: { type: 'string' },
      status: { type: 'string', enum: ['draft', 'published', 'scheduled'], default: 'draft' },
      contentText: { type: 'string' },
      publishedAt: publishDateSchema,
    },
  },
  output: z.object({ id: z.string(), postTypeSlug: z.string(), title: z.string(), slug: z.string(), status: z.string() }),
  async check(ctx, args) {
    if (!userHas(ctx.user, 'posts:create')) throw new ToolError('FORBIDDEN', 'Forbidden: missing posts:create permission', 403);
    if (!args.title.trim()) throw new ToolError('VALIDATION_ERROR', 'title is required', 400);
    if (args.status === 'scheduled' && !args.publishedAt) throw new ToolError('VALIDATION_ERROR', 'A scheduled post needs publishedAt.', 400);
    if (PUBLISH_STATUSES.includes(args.status) && !canPublish(ctx.user)) {
      throw new ToolError('FORBIDDEN', 'Forbidden: your role cannot publish content directly. Save as draft or pending review.', 403);
    }
  },
  async snapshot(ctx, _args, output) {
    return output ? postState(ctx, output.id) : { target: 'post:new', state: null };
  },
  async preview(ctx, args) {
    return {
      postTypeSlug: args.postType,
      title: args.title.trim(),
      slug: slugFor(args),
      excerpt: args.excerpt ?? null,
      status: args.status,
      ...(args.publishedAt ? { publishedAt: args.publishedAt } : {}),
      authorId: ctx.user.id,
      ...(args.contentText?.trim() ? { contentText: args.contentText.trim() } : {}),
    };
  },
  async restore(ctx, _before, output) {
    await execRun(ctx.db.delete(posts).where(eq(posts.id, output.id)));
    if (ctx.conn.dialect === 'sqlite') deletePostFromFts(ctx.conn.sqlite!, output.id);
    publicRouteCache.invalidateAll();
  },
  async run(ctx, args) {
    await createPost.check!(ctx, args);
    const title = args.title.trim();
    const slug = slugFor(args);
    const nowIso = new Date().toISOString();
    const id = randomUUID();
    const blocks = args.contentText?.trim() ? [{ type: 'paragraph', content: [{ type: 'text', text: args.contentText.trim() }] }] : [];
    const excerpt = args.excerpt ?? null;
    await execRun(
      ctx.db.insert(posts).values({
        id,
        postTypeSlug: args.postType,
        title,
        slug,
        excerpt,
        contentBlocks: JSON.stringify(blocks),
        authorId: ctx.user.id,
        status: args.status,
        publishedAt: args.status === 'published' ? (args.publishedAt ?? nowIso) : args.status === 'scheduled' ? args.publishedAt! : null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    );
    syncSearch(ctx, { id, postTypeSlug: args.postType, slug, title, excerpt, contentBlocks: JSON.stringify(blocks), status: args.status, visibility: 'public' });
    publicRouteCache.invalidateAll();
    void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug: args.postType, title, status: args.status, isNew: true, actorId: ctx.user.id, source: 'mcp' });
    void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug: args.postType, oldStatus: null, newStatus: args.status, actorId: ctx.user.id, source: 'mcp' });
    return { id, postTypeSlug: args.postType, title, slug, status: args.status };
  },
});

const updatePostInput = z.object({
  id: z.coerce.string().default(''),
  title: z.string().optional(),
  excerpt: z.string().optional(),
  status: z.enum(POST_STATUSES).optional(),
  publishedAt: publishDate,
});

async function writePost(
  ctx: ToolContext,
  existing: typeof posts.$inferSelect,
  next: { title: string; excerpt: string | null; status: PostStatus; publishedAt: string | null }
): Promise<void> {
  const nowIso = new Date().toISOString();
  await execTransaction(ctx.db, async (tx) => {
    // Same as the admin API: keep the live version before changing a published post.
    if (existing.status === 'published') {
      await archivePostRevision(tx, { postId: existing.id, authorId: ctx.user.id, title: existing.title, contentBlocksJson: existing.contentBlocks });
    }
    await execRun(tx.update(posts).set({ ...next, updatedAt: nowIso }).where(eq(posts.id, existing.id)));
  });
  syncSearch(ctx, { ...existing, title: next.title, excerpt: next.excerpt, status: next.status });
  publicRouteCache.invalidateAll();
  void pluginEngine.hooks.emit('save_post', { postId: existing.id, postTypeSlug: existing.postTypeSlug, title: next.title, status: next.status, isNew: false, actorId: ctx.user.id, source: 'mcp' });
  if (next.status !== existing.status) {
    void pluginEngine.hooks.emit('transition_post_status', { postId: existing.id, postTypeSlug: existing.postTypeSlug, oldStatus: existing.status, newStatus: next.status, actorId: ctx.user.id, source: 'mcp' });
  }
}

const updatePost = defineTool({
  name: 'update_post',
  risk: 'low',
  reversible: true,
  idempotent: true,
  description: 'Update an existing post or page by ID (requires posts:update).',
  kind: 'write',
  permission: 'posts:update',
  // Only a draft that stays a draft: anything visitors can see (or will see) is reviewed first.
  async lowRisk(ctx: ToolContext, args: { id: string; status?: string }) {
    const post = await execGet(ctx.db.select({ status: posts.status }).from(posts).where(eq(posts.id, args.id)));
    return Boolean(post) && ![post!.status, args.status ?? post!.status].some((s) => PUBLISH_STATUSES.includes(s as never));
  },
  input: updatePostInput,
  inputSchema: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      excerpt: { type: 'string' },
      status: { type: 'string', enum: ['draft', 'published', 'scheduled', 'archived'] },
      publishedAt: publishDateSchema,
    },
  },
  output: z.object({ updated: z.boolean(), id: z.string(), status: z.string() }),
  async check(ctx, args) {
    if (!userHas(ctx.user, 'posts:update')) throw new ToolError('FORBIDDEN', 'Forbidden: missing posts:update permission', 403);
    const existing = await execGet(ctx.db.select().from(posts).where(eq(posts.id, args.id)));
    if (!existing) throw new ToolError('NOT_FOUND', `Post '${args.id}' not found`, 404);
    if (!canMutatePost(ctx.user, existing.authorId)) throw new ToolError('FORBIDDEN', 'Forbidden: you can only edit your own content.', 403);
    const nextStatus = args.status ?? existing.status;
    if (nextStatus === 'scheduled' && !(args.publishedAt ?? existing.publishedAt)) throw new ToolError('VALIDATION_ERROR', 'A scheduled post needs publishedAt.', 400);
    const denial = checkStatusChange(ctx.user, existing.status, nextStatus);
    if (denial?.code === 'INVALID_TRANSITION') throw new ToolError('INVALID_TRANSITION', `Cannot move a post from '${existing.status}' to '${nextStatus}'.`, 422);
    if (denial) throw new ToolError('FORBIDDEN', 'Forbidden: your role cannot publish or change published content.', 403);
  },
  snapshot: (ctx, args) => postState(ctx, args.id),
  async preview(_ctx, args, before) {
    if (!before.state) return null;
    return {
      ...before.state,
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.excerpt !== undefined ? { excerpt: args.excerpt } : {}),
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.publishedAt !== undefined ? { publishedAt: args.publishedAt } : {}),
    };
  },
  async restore(ctx, before) {
    const s = before.state as { id: string; title: string; excerpt: string | null; status: PostStatus; publishedAt: string | null };
    const existing = await execGet(ctx.db.select().from(posts).where(eq(posts.id, s.id)));
    if (!existing) throw new ToolError('NOT_FOUND', 'The post no longer exists.', 409);
    await writePost(ctx, existing, { title: s.title, excerpt: s.excerpt, status: s.status, publishedAt: s.publishedAt });
  },
  async run(ctx, args) {
    await updatePost.check!(ctx, args);
    const existing = (await execGet(ctx.db.select().from(posts).where(eq(posts.id, args.id))))!;
    const nextStatus = args.status ?? existing.status;
    const nowIso = new Date().toISOString();
    await writePost(ctx, existing, {
      title: args.title ?? existing.title,
      excerpt: args.excerpt ?? existing.excerpt,
      status: nextStatus,
      publishedAt: args.publishedAt ?? (nextStatus === 'published' && !existing.publishedAt ? nowIso : existing.publishedAt),
    });
    return { updated: true, id: args.id, status: nextStatus };
  },
});

// ---------------------------------------------------------------------------------------------
// Write tools: settings and models

/** The settings an AI may change; keys as in `/api/v1/settings`, stored as site_settings rows. */
const SETTING_KEYS = { siteTitle: 'site_title', siteTagline: 'site_tagline', footerText: 'footer_text' } as const;
type SettingName = keyof typeof SETTING_KEYS;

const settingsInput = z
  .object({
    siteTitle: z.string().trim().min(1).max(100).optional(),
    siteTagline: z.string().trim().max(200).optional(),
    footerText: z.string().trim().max(300).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Give at least one setting.');

async function writeSettings(ctx: ToolContext, values: Partial<Record<SettingName, string | null>>): Promise<void> {
  const nowIso = new Date().toISOString();
  await execTransaction(ctx.db, async (tx) => {
    for (const [name, value] of Object.entries(values) as Array<[SettingName, string | null]>) {
      const key = SETTING_KEYS[name];
      if (value === null) {
        await execRun(tx.delete(siteSettings).where(eq(siteSettings.key, key)));
      } else {
        await execRun(
          tx.insert(siteSettings).values({ key, value, isPublic: true, updatedAt: nowIso }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } })
        );
      }
    }
  });
  publicRouteCache.invalidateAll();
}

const updateSettings = defineTool({
  name: 'update_site_settings',
  risk: 'medium',
  reversible: true,
  idempotent: true,
  description: 'Change the site title, tagline or footer text (requires settings:manage).',
  kind: 'write',
  permission: 'settings:manage',
  deny: (ctx) => (userHas(ctx.user, 'settings:manage') ? null : 'Forbidden: settings:manage required.'),
  input: settingsInput,
  output: z.object({ updated: z.array(z.string()) }),
  async check(ctx) {
    if (!userHas(ctx.user, 'settings:manage')) throw new ToolError('FORBIDDEN', 'Forbidden: settings:manage required.', 403);
  },
  async snapshot(ctx, args) {
    const names = (Object.keys(SETTING_KEYS) as SettingName[]).filter((n) => args[n] !== undefined);
    const rows = await execAll(ctx.db.select().from(siteSettings).where(inArray(siteSettings.key, names.map((n) => SETTING_KEYS[n]))));
    const byKey = new Map(rows.map((r) => [r.key, r.value]));
    return { target: 'settings', state: Object.fromEntries(names.map((n) => [n, byKey.get(SETTING_KEYS[n]) ?? null])) };
  },
  async preview(_ctx, args, before) {
    return Object.fromEntries(Object.keys(before.state ?? {}).map((n) => [n, args[n as SettingName]]));
  },
  async restore(ctx, before) {
    await writeSettings(ctx, before.state as Partial<Record<SettingName, string | null>>);
  },
  async run(ctx, args) {
    await updateSettings.check!(ctx, args);
    const values = Object.fromEntries((Object.keys(SETTING_KEYS) as SettingName[]).filter((n) => args[n] !== undefined).map((n) => [n, args[n]!]));
    await writeSettings(ctx, values);
    return { updated: Object.keys(values) };
  },
});

const toToolError = (err: unknown): never => {
  if (err instanceof SchemaError) throw new ToolError(err.code, err.message, err.httpStatus);
  throw err;
};

const createModelTool = defineTool({
  name: 'create_model',
  risk: 'high',
  reversible: true,
  idempotent: false,
  description:
    'Create a Model Builder model (its own database table) with fields and relations (requires schema:manage). Same input as POST /api/v1/models.',
  kind: 'write',
  permission: 'schema:manage',
  backup: 'full',
  transactional: false,
  deny: (ctx) => (userHas(ctx.user, 'schema:manage') ? null : 'Forbidden: schema:manage required.'),
  input: ModelInputSchema,
  output: z.custom<ModelDefinition>(),
  async check(ctx, args) {
    if (!userHas(ctx.user, 'schema:manage')) throw new ToolError('FORBIDDEN', 'Forbidden: schema:manage required.', 403);
    if (await getModel(ctx.conn, args.slug).catch(toToolError)) throw new ToolError('MODEL_ALREADY_EXISTS', `Model '${args.slug}' already exists.`, 409);
  },
  async snapshot(ctx, args) {
    const model = await getModel(ctx.conn, args.slug);
    return { target: `model:${args.slug}`, state: model ? { ...model } : null };
  },
  async preview(_ctx, args) {
    return { ...args };
  },
  async restore(ctx, _before, output) {
    if ((await countRows(ctx.conn, output.slug)) > 0) {
      throw new ToolError('UNDO_REFUSED', `Model '${output.slug}' has records now; delete them first or remove the model in the Models screen.`, 409);
    }
    // Empty table (checked above); deleteModel still takes its own backup first.
    await deleteModel(ctx.conn, output.slug, { actor: ctx.user.id, confirm: true }).catch(toToolError);
  },
  async run(ctx, args) {
    await createModelTool.check!(ctx, args);
    return createModel(ctx.conn, args, { actor: ctx.user.id }).catch(toToolError);
  },
});

const listTerms = defineTool({
  name: 'list_terms',
  description: 'List the terms (categories, tags, ...) of a taxonomy.',
  kind: 'read',
  permission: null,
  siteContent: true,
  input: z.object({ taxonomy: z.string().default('category'), limit: z.coerce.number().default(100) }),
  inputSchema: {
    type: 'object',
    properties: { taxonomy: { type: 'string', default: 'category' }, limit: { type: 'number', default: 100 } },
  },
  output: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() }).passthrough()),
  async run(ctx, args) {
    const limit = Math.min(Math.max(args.limit, 1), 500);
    return execAll(ctx.db.select().from(terms).where(eq(terms.taxonomySlug, args.taxonomy)).orderBy(asc(terms.name)).limit(limit));
  },
});

const searchContent = defineTool({
  name: 'search_content',
  description: 'Full-text search of published, public content. Never returns drafts or members-only posts.',
  kind: 'read',
  permission: null,
  siteContent: true,
  input: z.object({ query: z.coerce.string().default(''), limit: z.coerce.number().default(10) }),
  inputSchema: {
    type: 'object',
    required: ['query'],
    properties: { query: { type: 'string' }, limit: { type: 'number', default: 10 } },
  },
  output: z.array(z.object({ id: z.string(), title: z.string(), slug: z.string() })),
  async run(ctx, args) {
    const q = args.query.trim();
    if (!q) throw new ToolError('VALIDATION_ERROR', 'query is required', 400);
    return searchPublished(ctx.conn, q.slice(0, 200), Math.min(Math.max(args.limit, 1), 50));
  },
});

// ---------------------------------------------------------------------------------------------
// Write tools: terms

const termSlug = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `term-${Date.now()}`;

const createTermInput = z.object({
  taxonomy: z.string().default('category'),
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(200).optional(),
  description: z.string().max(1000).optional(),
  parentId: z.string().optional(),
});

const createTerm = defineTool({
  name: 'create_term',
  risk: 'low',
  reversible: true,
  idempotent: false,
  description: 'Create a category, tag or other taxonomy term (requires posts:create).',
  kind: 'write',
  permission: 'posts:create',
  // A new term is invisible until content uses it, so it may be written at once.
  lowRisk: true,
  input: createTermInput,
  inputSchema: {
    type: 'object',
    required: ['name'],
    properties: {
      taxonomy: { type: 'string', default: 'category' },
      name: { type: 'string' },
      slug: { type: 'string' },
      description: { type: 'string' },
      parentId: { type: 'string' },
    },
  },
  output: z.object({ id: z.string(), taxonomy: z.string(), name: z.string(), slug: z.string() }),
  async check(ctx, args) {
    if (!userHas(ctx.user, 'posts:create')) throw new ToolError('FORBIDDEN', 'Forbidden: missing posts:create permission', 403);
    const tax = await execGet(ctx.db.select().from(taxonomies).where(eq(taxonomies.slug, args.taxonomy)));
    if (!tax) throw new ToolError('TAXONOMY_NOT_FOUND', `Taxonomy '${args.taxonomy}' not found.`, 404);
    const slug = args.slug || termSlug(args.name);
    const dup = await execGet(ctx.db.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, args.taxonomy), eq(terms.slug, slug))));
    if (dup) throw new ToolError('TERM_EXISTS', `Term '${slug}' already exists.`, 409);
  },
  async snapshot(ctx, _args, output) {
    if (!output) return { target: 'term:new', state: null };
    const row = await execGet(ctx.db.select().from(terms).where(eq(terms.id, output.id)));
    return { target: `term:${output.id}`, state: row ? { ...row } : null };
  },
  async preview(_ctx, args) {
    return { taxonomy: args.taxonomy, name: args.name, slug: args.slug || termSlug(args.name), description: args.description ?? null };
  },
  async restore(ctx, _before, output) {
    await execRun(ctx.db.delete(terms).where(eq(terms.id, output.id)));
    publicRouteCache.invalidateAll();
  },
  async run(ctx, args) {
    await createTerm.check!(ctx, args);
    const tax = (await execGet(ctx.db.select().from(taxonomies).where(eq(taxonomies.slug, args.taxonomy))))!;
    const slug = args.slug || termSlug(args.name);
    const id = randomUUID();
    await execRun(
      ctx.db.insert(terms).values({
        id,
        taxonomySlug: args.taxonomy,
        name: args.name,
        slug,
        description: args.description ?? null,
        parentId: tax.hierarchical ? (args.parentId ?? null) : null,
        createdAt: new Date().toISOString(),
      })
    );
    publicRouteCache.invalidateAll();
    return { id, taxonomy: args.taxonomy, name: args.name, slug };
  },
});

const listRoutes = defineTool({
  name: 'list_routes',
  description: 'List URL redirects (from path or regex pattern, target, status code, isRegex).',
  kind: 'read',
  permission: 'settings:manage',
  deny: (ctx) => (userHas(ctx.user, 'settings:manage') ? null : 'Forbidden: settings:manage required.'),
  input: z.object({ limit: z.coerce.number().default(100) }),
  inputSchema: { type: 'object', properties: { limit: { type: 'number', default: 100 } } },
  output: z.array(z.object({ id: z.string(), fromPath: z.string(), toUrl: z.string(), statusCode: z.number(), isRegex: z.boolean() })),
  async run(ctx, args) {
    const limit = Math.min(Math.max(args.limit, 1), 500);
    return execAll(
      ctx.db
        .select({ id: redirects.id, fromPath: redirects.fromPath, toUrl: redirects.toUrl, statusCode: redirects.statusCode, isRegex: redirects.isRegex })
        .from(redirects)
        .orderBy(asc(redirects.fromPath))
        .limit(limit)
    );
  },
});

const createRoute = defineTool({
  name: 'create_route',
  risk: 'medium',
  reversible: true,
  idempotent: false,
  description: 'Create a URL redirect (301/302) from a site path to a target (requires settings:manage). Needs approval.',
  kind: 'write',
  permission: 'settings:manage',
  deny: (ctx) => (userHas(ctx.user, 'settings:manage') ? null : 'Forbidden: settings:manage required.'),
  input: z.object({
    fromPath: z.string().trim().min(1).max(300),
    toUrl: z.string().trim().min(1).max(1000),
    statusCode: z.coerce.number().refine((n) => n === 301 || n === 302, 'statusCode must be 301 or 302').default(301),
  }),
  inputSchema: {
    type: 'object',
    required: ['fromPath', 'toUrl'],
    properties: { fromPath: { type: 'string' }, toUrl: { type: 'string' }, statusCode: { type: 'number', enum: [301, 302, 307, 308], default: 301 } },
  },
  output: z.object({ id: z.string(), fromPath: z.string(), toUrl: z.string(), statusCode: z.number() }),
  async check(ctx) {
    if (!userHas(ctx.user, 'settings:manage')) throw new ToolError('FORBIDDEN', 'Forbidden: settings:manage required.', 403);
  },
  async snapshot(_ctx, _args, output) {
    return { target: output ? `route:${output.id}` : 'route:new', state: null };
  },
  async preview(_ctx, args) {
    return { fromPath: args.fromPath, toUrl: args.toUrl, statusCode: args.statusCode };
  },
  async restore(ctx, _before, output) {
    try {
      await deleteRedirect(ctx.db, output.id);
    } catch (err) {
      if (!(err instanceof RedirectError)) throw err;
    }
    publicRouteCache.invalidateAll();
  },
  async run(ctx, args) {
    await createRoute.check!(ctx, args);
    try {
      const row = await createRedirect(ctx.db, { fromPath: args.fromPath, toUrl: args.toUrl, statusCode: args.statusCode as 301 | 302 | 307 | 308 });
      publicRouteCache.invalidateAll();
      return { id: row.id, fromPath: row.fromPath, toUrl: row.toUrl, statusCode: row.statusCode };
    } catch (err) {
      if (err instanceof RedirectError) throw new ToolError(err.code, err.message, err.httpStatus);
      throw err;
    }
  },
});

const getAuditEvents = defineTool({
  name: 'get_audit_events',
  description: 'Read the AI action audit log (requires settings:manage).',
  kind: 'read',
  siteContent: true, // it holds text that users and visitors wrote (tool inputs): the answer carries the data notice
  permission: 'settings:manage',
  deny: (ctx) => (userHas(ctx.user, 'settings:manage') ? null : 'Forbidden: settings:manage required.'),
  input: z.object({ tool: z.string().optional(), outcome: z.string().optional(), limit: z.coerce.number().default(50) }),
  inputSchema: {
    type: 'object',
    properties: { tool: { type: 'string' }, outcome: { type: 'string' }, limit: { type: 'number', default: 50 } },
  },
  output: anyJson,
  async run(ctx, args) {
    const r = await listAudit(ctx.conn, { tool: args.tool, outcome: args.outcome, limit: Math.min(Math.max(args.limit, 1), 200) });
    return r.items;
  },
});

const SEO_STATE = { id: posts.id, seoTitle: posts.seoTitle, seoDescription: posts.seoDescription, authorId: posts.authorId };

const updateSeoFields = defineTool({
  name: 'update_seo_fields',
  risk: 'low',
  reversible: true,
  idempotent: true,
  description: 'Set the SEO title and meta description of a post (requires posts:update).',
  kind: 'write',
  permission: 'posts:update',
  // Search-snippet text only; the page body and visibility are untouched.
  lowRisk: true,
  input: z.object({
    id: z.coerce.string().default(''),
    seoTitle: z.string().trim().max(70).optional(),
    seoDescription: z.string().trim().max(160).optional(),
  }),
  inputSchema: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string' }, seoTitle: { type: 'string', maxLength: 70 }, seoDescription: { type: 'string', maxLength: 160 } },
  },
  output: z.object({ updated: z.boolean(), id: z.string() }),
  async check(ctx, args) {
    if (!userHas(ctx.user, 'posts:update')) throw new ToolError('FORBIDDEN', 'Forbidden: missing posts:update permission', 403);
    if (args.seoTitle === undefined && args.seoDescription === undefined) throw new ToolError('VALIDATION_ERROR', 'Give seoTitle or seoDescription.', 400);
    const existing = await execGet(ctx.db.select(SEO_STATE).from(posts).where(eq(posts.id, args.id)));
    if (!existing) throw new ToolError('NOT_FOUND', `Post '${args.id}' not found`, 404);
    if (!canMutatePost(ctx.user, existing.authorId)) throw new ToolError('FORBIDDEN', 'Forbidden: you can only edit your own content.', 403);
  },
  async snapshot(ctx, args) {
    const row = await execGet(ctx.db.select(SEO_STATE).from(posts).where(eq(posts.id, args.id)));
    return { target: `post-seo:${args.id}`, state: row ? { ...row } : null };
  },
  async preview(_ctx, args, before) {
    if (!before.state) return null;
    return {
      ...before.state,
      ...(args.seoTitle !== undefined ? { seoTitle: args.seoTitle } : {}),
      ...(args.seoDescription !== undefined ? { seoDescription: args.seoDescription } : {}),
    };
  },
  async restore(ctx, before) {
    const s = before.state as { id: string; seoTitle: string | null; seoDescription: string | null };
    await execRun(ctx.db.update(posts).set({ seoTitle: s.seoTitle, seoDescription: s.seoDescription, updatedAt: new Date().toISOString() }).where(eq(posts.id, s.id)));
    publicRouteCache.invalidateAll();
  },
  async run(ctx, args) {
    await updateSeoFields.check!(ctx, args);
    await execRun(
      ctx.db
        .update(posts)
        .set({
          ...(args.seoTitle !== undefined ? { seoTitle: args.seoTitle || null } : {}),
          ...(args.seoDescription !== undefined ? { seoDescription: args.seoDescription || null } : {}),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(posts.id, args.id))
    );
    publicRouteCache.invalidateAll();
    return { updated: true, id: args.id };
  },
});

const BUILTIN_TOOLS = [
  listPosts,
  getPost,
  createPost,
  updatePost,
  listMedia,
  getSiteSettings,
  analysis('site_summary', 'Read-only site summary (post counts by type/status, languages, plugins, active theme).', runSiteSummary),
  analysis('seo_audit', 'Read-only SEO audit (missing SEO titles/descriptions, duplicate titles, images missing alt text).', runSeoAudit),
  analysis('unused_media', 'List uploaded media assets not referenced by any post, custom field, or setting.', runUnusedMedia),
  analysis('broken_internal_links', 'Find internal links in post content pointing to missing or unpublished URLs.', runBrokenInternalLinks),
  accessibilityAudit,
  updateSettings,
  createModelTool,
  listTerms,
  searchContent,
  createTerm,
  listRoutes,
  createRoute,
  getAuditEvents,
  updateSeoFields,
] as unknown as AiTool[];

for (const tool of BUILTIN_TOOLS) registerTool(tool);
