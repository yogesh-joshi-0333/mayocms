/**
 * @module services/ai/mcp-catalog.ts
 * @description The MCP tools (from the AI tool registry), resources and prompts Mayo offers. Shared by the MCP endpoint and the
 * generated site context (`/api/v1/ai/context`, `mayo://context`, AGENTS.md).
 */

import './builtin-tools.js';
import { listTools, toolAnnotations, toolInputSchema, toolRisk, toolVisibleTo } from './tool-registry.js';
import type { AuthenticatedUser } from '../auth/auth-service.js';

/**
 * The catalogue is handed to MCP clients and the site context as-is, so it is
 * frozen deep: a caller mutating an entry (above all an `editorOnly` flag)
 * must not change what the next caller is offered or allowed to read.
 */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

/** MCP view of the tool registry (`tools/list`). */
export const MCP_TOOLS = frozen(listTools().map((t) => ({ name: t.name, description: t.description, inputSchema: toolInputSchema(t), annotations: toolAnnotations(t), _meta: { 'mayo/risk': toolRisk(t) } })));

/**
 * Tools this caller may use, for MCP `tools/list` (#173): like resources and
 * prompts, the list hides what the caller cannot call. The REST catalogue
 * stays complete for the admin; calls are still refused by the gateway.
 */
export function mcpToolsForUser(user: AuthenticatedUser) {
  return listTools()
    .filter((t) => toolVisibleTo(user, t))
    .map((t) => ({ name: t.name, description: t.description, inputSchema: toolInputSchema(t), annotations: toolAnnotations(t), _meta: { 'mayo/risk': toolRisk(t) } }));
}

/**
 * Concrete resources. `editorOnly` ones describe the whole site (drafts, models, settings
 * shape), so `resources/list` hides them from callers below editor level and
 * `resources/read` refuses them (#173: list hides unreadable items).
 */
export const MCP_RESOURCES = frozen([
  {
    uri: 'mayo://context',
    name: 'Mayo site context',
    description: 'Site models, routes, active theme, and installed plugins for an AI assistant.',
    mimeType: 'application/json',
    editorOnly: true,
  },
  {
    uri: 'mayo://models',
    name: 'Mayo models',
    description: 'Model Builder models and post types with their fields.',
    mimeType: 'application/json',
    editorOnly: true,
  },
  {
    uri: 'mayo://schema',
    name: 'Mayo schema',
    description: 'Content schema: post types, taxonomies, menus and roles.',
    mimeType: 'application/json',
    editorOnly: true,
  },
] as const);

/** Parameterised resources (`resources/templates/list`). Reads follow the same rules as the tools. */
export const MCP_RESOURCE_TEMPLATES = frozen([
  {
    uriTemplate: 'mayo://posts/{id}',
    name: 'Mayo post',
    description: 'One post or page by id (or slug). Non-published posts need the same access as the get_post tool.',
    mimeType: 'application/json',
  },
] as const);

export const MCP_PROMPTS = frozen([
  {
    name: 'site_content_brief',
    description: 'Create a concise brief for content that fits this Mayo site.',
    arguments: [{ name: 'topic', description: 'The content topic', required: true }],
    editorOnly: false,
  },
  {
    name: 'mayo_system_prompt',
    description: 'System prompt for an AI working on this Mayo site: the generated site context plus the rules it must follow.',
    arguments: [],
    editorOnly: true,
  },
  {
    name: 'review_draft',
    description: 'Review one draft post: clarity, structure, headings, missing alt text and SEO basics. Suggestions only.',
    arguments: [{ name: 'postId', description: 'The post id (or slug) to review', required: true }],
    editorOnly: false,
  },
  {
    name: 'seo_audit',
    description: 'Audit the site for SEO basics with the seo_audit tool and explain the fixes in priority order.',
    arguments: [],
    editorOnly: false,
  },
  {
    name: 'alt_text_batch',
    description: 'Find media without alt text and suggest alt text for each; changes wait for human approval.',
    arguments: [{ name: 'limit', description: 'How many images to cover (default 20)', required: false }],
    editorOnly: false,
  },
] as const);
