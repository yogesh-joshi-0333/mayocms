/**
 * @module services/ai/mcp-catalog.ts
 * @description The MCP tools (from the AI tool registry), resources and prompts Mayo offers. Shared by the MCP endpoint and the
 * generated site context (`/api/v1/ai/context`, `mayo://context`, AGENTS.md).
 */

import './builtin-tools.js';
import { listTools, toolAnnotations, toolInputSchema, toolRisk } from './tool-registry.js';

/** MCP view of the tool registry (`tools/list`). */
export const MCP_TOOLS = listTools().map((t) => ({ name: t.name, description: t.description, inputSchema: toolInputSchema(t), annotations: toolAnnotations(t), _meta: { 'mayo/risk': toolRisk(t) } }));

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
