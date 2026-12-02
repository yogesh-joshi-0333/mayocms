/**
 * @module routes/mcp.ts
 * @description Built-in Model Context Protocol (MCP) Server endpoint (/api/v1/mcp).
 * Allows AI agents (Claude, Cursor, etc.) to inspect & manage CMS content securely
 * using Application Passwords (Basic Auth) or admin session cookies.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, desc, eq, or } from 'drizzle-orm';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { customPostTypes, mediaAssets, plugins, posts, siteSettings } from '../db/schema.js';
import { requireAuth } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getSiteDir } from '../config/paths.js';
import { canMutatePost, canPublish, PUBLISH_STATUSES } from '../services/content/content-rules.js';
import { archivePostRevision } from '../services/content/revision-service.js';
import { syncPostToFts } from '../services/content/search-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import {
  runBrokenInternalLinks,
  runSeoAudit,
  runSiteSummary,
  runUnusedMedia,
} from '../services/ai/mcp-analysis.js';

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

const MCP_TOOLS = [
  {
    name: 'list_posts',
    description: 'List posts or pages in Mayo.',
    inputSchema: {
      type: 'object',
      properties: {
        postType: { type: 'string', default: 'post' },
        status: { type: 'string', default: 'published' },
        limit: { type: 'number', default: 20 },
      },
    },
  },
  {
    name: 'get_post',
    description: 'Get a single post or page by ID or slug.',
    inputSchema: {
      type: 'object',
      required: ['idOrSlug'],
      properties: {
        postType: { type: 'string', default: 'post' },
        idOrSlug: { type: 'string' },
      },
    },
  },
  {
    name: 'create_post',
    description: 'Create a new post or page (requires posts:create).',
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
      },
    },
  },
  {
    name: 'update_post',
    description: 'Update an existing post or page by ID (requires posts:update).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        excerpt: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'published', 'scheduled', 'archived'] },
      },
    },
  },
  {
    name: 'list_media',
    description: 'List uploaded media assets.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', default: 20 } },
    },
  },
  {
    name: 'get_site_settings',
    description: 'Read public site settings (title, tagline, active theme, colors).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'site_summary',
    description: 'Read-only site summary (post counts by type/status, languages, plugins, active theme).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'seo_audit',
    description: 'Read-only SEO audit (missing SEO titles/descriptions, duplicate titles, images missing alt text).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'unused_media',
    description: 'List uploaded media assets not referenced by any post, custom field, or setting.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'broken_internal_links',
    description: 'Find internal links in post content pointing to missing or unpublished URLs.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const MCP_RESOURCES = [
  {
    uri: 'mayo://context',
    name: 'Mayo site context',
    description: 'Site models, routes, active theme, and installed plugins for an AI assistant.',
    mimeType: 'application/json',
  },
] as const;

const MCP_PROMPTS = [
  {
    name: 'site_content_brief',
    description: 'Create a concise brief for content that fits this Mayo site.',
    arguments: [{ name: 'topic', description: 'The content topic', required: true }],
  },
] as const;

async function readSiteContext(): Promise<string> {
  const { db } = getDatabase(getDbPath());
  const [settings, models, installedPlugins] = await Promise.all([
    execAll(db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings)),
    execAll(db.select({ slug: customPostTypes.slug, singularName: customPostTypes.singularName, pluralName: customPostTypes.pluralName }).from(customPostTypes)),
    execAll(db.select({ slug: plugins.slug, name: plugins.name, version: plugins.version, isActive: plugins.isActive }).from(plugins)),
  ]);
  const values = Object.fromEntries(settings.map(({ key, value }) => [key, value]));
  return JSON.stringify({
    site: { title: values.site_title ?? '', tagline: values.tagline ?? '', activeTheme: values.active_theme ?? 'default' },
    models,
    routes: ['/api/v1', '/wp-json/wp/v2', '/api/v1/mcp'],
    plugins: installedPlugins,
  });
}

function hasPerm(req: Request, perm: string): boolean {
  const u = req.userSession?.user;
  if (!u) return false;
  return u.roleId === 'super-admin' || u.permissions.includes(perm);
}

/** Whole-site views (drafts, all media, settings) are for editors and up, not subscribers. */
function canViewWholeSite(req: Request): boolean {
  const roleId = req.userSession?.user.roleId ?? '';
  return ['super-admin', 'admin', 'editor'].includes(roleId) || hasPerm(req, 'settings:manage');
}

export function mcpRouter(): Router {
  const router = Router();

  router.get('/', requireAuth(), (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: {
        name: 'mayo-mcp',
        version: '1.0.0',
        protocolVersion: '2024-11-05',
        transport: 'streamable-http',
        tools: MCP_TOOLS,
      },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.post('/', requireAuth(), async (req: Request, res: Response) => {
    const body = req.body as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };

    const rpcId = body?.id ?? null;
    const method = body?.method;
    const params = body?.params ?? {};

    if (method === 'initialize') {
      res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'mayo-mcp', version: '1.0.0' },
          capabilities: { tools: {}, resources: {}, prompts: {} },
        },
      });
      return;
    }

    if (method === 'tools/list') {
      res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { tools: MCP_TOOLS },
      });
      return;
    }

    if (method === 'resources/list') {
      res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { resources: MCP_RESOURCES } });
      return;
    }

    if (method === 'resources/read') {
      if (params.uri !== 'mayo://context') {
        res.status(404).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32002, message: 'Unknown MCP resource' } });
        return;
      }
      if (!canViewWholeSite(req)) {
        res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: editor access required.' } });
        return;
      }
      res.status(200).json({
        jsonrpc: '2.0', id: rpcId,
        result: { contents: [{ uri: 'mayo://context', mimeType: 'application/json', text: await readSiteContext() }] },
      });
      return;
    }

    if (method === 'prompts/list') {
      res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { prompts: MCP_PROMPTS } });
      return;
    }

    if (method === 'prompts/get') {
      if (params.name !== 'site_content_brief') {
        res.status(404).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Unknown MCP prompt' } });
        return;
      }
      const topic = String((params.arguments as Record<string, unknown> | undefined)?.topic ?? '').trim();
      res.status(200).json({
        jsonrpc: '2.0', id: rpcId,
        result: { description: 'Mayo site content brief', messages: [{ role: 'user', content: { type: 'text', text: `Use the mayo://context resource to write a brief for: ${topic}` } }] },
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const { db } = getDatabase(getDbPath());

      try {
        let payload: unknown;

        if (toolName === 'list_posts') {
          const postType = typeof args.postType === 'string' ? args.postType : 'post';
          const requestedStatus = (
            typeof args.status === 'string' ? args.status : 'published'
          ) as 'draft' | 'published' | 'scheduled' | 'archived' | 'trash';
          const canManageAll = ['super-admin', 'admin', 'editor'].includes(
            req.userSession?.user.roleId ?? ''
          );
          if (
            requestedStatus !== 'published' &&
            !canManageAll &&
            !hasPerm(req, 'posts:create')
          ) {
            throw new Error('Forbidden: insufficient permissions to list non-published content');
          }
          const status = requestedStatus;
          const limit = Math.min(Math.max(Number(args.limit ?? 20), 1), 100);
          const whereClause =
            status !== 'published' && !canManageAll
              ? and(
                  eq(posts.postTypeSlug, postType),
                  eq(posts.status, status),
                  eq(posts.authorId, req.userSession!.user.id)
                )
              : and(eq(posts.postTypeSlug, postType), eq(posts.status, status));
          payload = await execAll(db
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
            .limit(limit));
        } else if (toolName === 'get_post') {
          const postType = typeof args.postType === 'string' ? args.postType : 'post';
          const idOrSlug = String(args.idOrSlug ?? '');
          const row = await execGet(db
            .select()
            .from(posts)
            .where(
              and(
                eq(posts.postTypeSlug, postType),
                or(eq(posts.id, idOrSlug), eq(posts.slug, idOrSlug))
              )
            ));
          const canManageAll = ['super-admin', 'admin', 'editor'].includes(
            req.userSession?.user.roleId ?? ''
          );
          if (
            row &&
            row.status !== 'published' &&
            !canManageAll &&
            !(hasPerm(req, 'posts:create') && row.authorId === req.userSession!.user.id)
          ) {
            throw new Error('Forbidden: insufficient permissions to read non-published content');
          }
          payload = row
            ? { ...row, contentBlocks: JSON.parse(row.contentBlocks) as unknown[] }
            : null;
        } else if (toolName === 'create_post') {
          if (!hasPerm(req, 'posts:create')) {
            throw new Error('Forbidden: missing posts:create permission');
          }
          const title = String(args.title ?? '').trim();
          if (!title) throw new Error('title is required');
          const postType = typeof args.postType === 'string' ? args.postType : 'post';
          const status = (
            typeof args.status === 'string' ? args.status : 'draft'
          ) as 'draft' | 'published' | 'scheduled' | 'archived' | 'trash';
          if (PUBLISH_STATUSES.includes(status) && !canPublish(req.userSession!.user)) {
            throw new Error('Forbidden: your role cannot publish content directly. Save as draft or pending review.');
          }
          const slugBase =
            typeof args.slug === 'string' && args.slug.trim()
              ? args.slug.trim()
              : title
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-')
                  .replace(/^-+|-+$/g, '') || `post-${Date.now()}`;
          const nowIso = new Date().toISOString();
          const id = randomUUID();
          const blocks =
            typeof args.contentText === 'string' && args.contentText.trim()
              ? [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: args.contentText.trim() }],
                  },
                ]
              : [];
          await execRun(db.insert(posts)
            .values({
              id,
              postTypeSlug: postType,
              title,
              slug: slugBase,
              excerpt: typeof args.excerpt === 'string' ? args.excerpt : null,
              contentBlocks: JSON.stringify(blocks),
              authorId: req.userSession!.user.id,
              status,
              publishedAt: status === 'published' ? nowIso : null,
              createdAt: nowIso,
              updatedAt: nowIso,
            }));
          const searchConnection = getDatabase(getDbPath());
          if (searchConnection.dialect === 'sqlite') syncPostToFts(searchConnection.sqlite!, {
            id,
            postTypeSlug: postType,
            slug: slugBase,
            title,
            excerpt: typeof args.excerpt === 'string' ? args.excerpt : null,
            contentBlocks: JSON.stringify(blocks),
            status,
            visibility: 'public',
          });
          publicRouteCache.invalidateAll();
          void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug: postType, title, status, isNew: true });
          void pluginEngine.hooks.emit('transition_post_status', { postId: id, oldStatus: null, newStatus: status });
          payload = { id, postTypeSlug: postType, title, slug: slugBase, status };
        } else if (toolName === 'update_post') {
          if (!hasPerm(req, 'posts:update')) {
            throw new Error('Forbidden: missing posts:update permission');
          }
          const id = String(args.id ?? '');
          const existing = await execGet(db.select().from(posts).where(eq(posts.id, id)));
          if (!existing) throw new Error(`Post '${id}' not found`);
          const user = req.userSession!.user;
          if (!canMutatePost(user, existing.authorId)) {
            throw new Error('Forbidden: you can only edit your own content.');
          }
          const nowIso = new Date().toISOString();
          const nextStatus = (
            typeof args.status === 'string' ? args.status : existing.status
          ) as 'draft' | 'published' | 'scheduled' | 'archived' | 'trash';
          if (nextStatus !== existing.status && PUBLISH_STATUSES.includes(nextStatus) && !canPublish(user)) {
            throw new Error('Forbidden: your role cannot publish content directly.');
          }
          const title = typeof args.title === 'string' ? args.title : existing.title;
          const excerpt = typeof args.excerpt === 'string' ? args.excerpt : existing.excerpt;
          await execTransaction(db, async (tx) => {
            // Same as the admin API: keep the live version before changing a published post.
            if (existing.status === 'published') {
              await archivePostRevision(tx as unknown as typeof db, {
                postId: id,
                authorId: user.id,
                title: existing.title,
                contentBlocksJson: existing.contentBlocks,
              });
            }
            await execRun(tx.update(posts)
              .set({
                title,
                excerpt,
                status: nextStatus,
                publishedAt:
                  nextStatus === 'published' && !existing.publishedAt ? nowIso : existing.publishedAt,
                updatedAt: nowIso,
              })
              .where(eq(posts.id, id)));
          });
          const searchConnection = getDatabase(getDbPath());
          if (searchConnection.dialect === 'sqlite') syncPostToFts(searchConnection.sqlite!, {
            id,
            postTypeSlug: existing.postTypeSlug,
            slug: existing.slug,
            title,
            excerpt,
            contentBlocks: existing.contentBlocks,
            status: nextStatus,
            visibility: existing.visibility,
          });
          publicRouteCache.invalidateAll();
          void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug: existing.postTypeSlug, title, status: nextStatus, isNew: false });
          if (nextStatus !== existing.status) {
            void pluginEngine.hooks.emit('transition_post_status', { postId: id, oldStatus: existing.status, newStatus: nextStatus });
          }
          payload = { updated: true, id, status: nextStatus };
        } else if (toolName === 'list_media') {
          if (!hasPerm(req, 'media:upload')) {
            res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: media:upload required.' } });
            return;
          }
          const limit = Math.min(Math.max(Number(args.limit ?? 20), 1), 100);
          payload = await execAll(db.select().from(mediaAssets).limit(limit));
        } else if (toolName === 'get_site_settings') {
          const rows = await execAll(db.select().from(siteSettings).where(eq(siteSettings.isPublic, true)));
          payload = Object.fromEntries(rows.map((r) => [r.key, r.value]));
        } else if (toolName === 'site_summary') {
          if (!canViewWholeSite(req)) {
            res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: editor access required.' } });
            return;
          }
          payload = await runSiteSummary(db);
        } else if (toolName === 'seo_audit') {
          if (!canViewWholeSite(req)) {
            res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: editor access required.' } });
            return;
          }
          payload = await runSeoAudit(db);
        } else if (toolName === 'unused_media') {
          if (!canViewWholeSite(req)) {
            res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: editor access required.' } });
            return;
          }
          payload = await runUnusedMedia(db);
        } else if (toolName === 'broken_internal_links') {
          if (!canViewWholeSite(req)) {
            res.status(403).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32001, message: 'Forbidden: editor access required.' } });
            return;
          }
          payload = await runBrokenInternalLinks(db);
        } else {
          res.status(400).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          });
          return;
        }

        res.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          },
        });
      } catch (err) {
        res.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            isError: true,
            content: [
              { type: 'text', text: err instanceof Error ? err.message : 'Tool execution failed' },
            ],
          },
        });
      }
      return;
    }

    res.status(400).json({
      jsonrpc: '2.0',
      id: rpcId,
      error: { code: -32601, message: `Unsupported MCP method: ${String(method)}` },
    });
  });

  return router;
}
