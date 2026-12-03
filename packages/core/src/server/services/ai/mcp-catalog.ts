/**
 * @module services/ai/mcp-catalog.ts
 * @description The MCP tools, resources and prompts Mayo offers. Shared by the MCP endpoint and the
 * generated site context (`/api/v1/ai/context`, `mayo://context`, AGENTS.md).
 */

export const MCP_TOOLS = [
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
  {
    name: 'accessibility_audit',
    description:
      'Read-only accessibility (WCAG 2.2) check of published content without a browser: image alt text, heading order, link and button names, table headers, frame titles, form labels, brand colour contrast and site language. Editors see every post, authors and contributors only their own.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'number', default: 1 },
        limit: { type: 'number', default: 20, maximum: 100 },
      },
    },
  },
];

export const MCP_RESOURCES = [
  {
    uri: 'mayo://context',
    name: 'Mayo site context',
    description: 'Site models, routes, active theme, and installed plugins for an AI assistant.',
    mimeType: 'application/json',
  },
] as const;

export const MCP_PROMPTS = [
  {
    name: 'site_content_brief',
    description: 'Create a concise brief for content that fits this Mayo site.',
    arguments: [{ name: 'topic', description: 'The content topic', required: true }],
  },
  {
    name: 'mayo_system_prompt',
    description: 'System prompt for an AI working on this Mayo site: the generated site context plus the rules it must follow.',
    arguments: [],
  },
] as const;
