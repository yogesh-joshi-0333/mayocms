/**
 * @module routes/ai.ts
 * @description AI endpoints (/api/v1/ai): the generated site context (same data as the `mayo://context`
 * MCP resource, editor-level access) and the AI tool registry (`/tools`, `/tools/:name`).
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getSiteDir } from '../config/paths.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { buildSiteContext, scheduleAgentsRefresh, siteContextMarkdown } from '../services/ai/site-context.js';
import { UNTRUSTED_NOTICE } from '../services/ai/untrusted.js';
import { describeTool, getTool, listTools, ToolError, type ToolVia } from '../services/ai/tool-registry.js';
import { getAiPolicy, invokeTool, listAudit, POLICY_MODES, recordAudit, setAiPolicy, type AuditOutcome } from '../services/ai/ai-gateway.js';
import { approveProposal, getProposal, listProposals, rejectProposal, undoProposal } from '../services/ai/proposals.js';
import { execAll } from '../db/async-adapter.js';
import { getAssistantSettings, setAssistantSettings } from '../services/ai/assistant-config.js';
import { getAiBudgetStatus } from '../services/ai/ai-budget.js';
import { runAssistant } from '../services/ai/assistant.js';
import { roles } from '../db/schema.js';
import '../services/ai/builtin-tools.js';
import { canViewWholeSite, hasPerm, toolContext } from './mcp.js';
import { createAiRateLimiters } from '../middleware/rate-limit.js';
import { API_VERSION } from '../http/api-version.js';
import { sendPagedItems } from '../http/respond.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

export function sendError(res: Response, err: unknown): void {
  if (err instanceof ToolError) {
    res.status(err.httpStatus).json({ success: false, error: { code: err.code, message: err.message, httpStatus: err.httpStatus }, meta: meta() });
    return;
  }
  throw err;
}

const dbPath = () => process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');

export function aiRouter(): Router {
  const router = Router();
  // AI-flagged callers spend their AI budget on every /ai route, and assistant chat always
  // counts (it spends provider calls); humans browsing Admin → AI do not (#172).
  // requireAuth first so the limiter can key by application password or user.
  router.use(requireAuth(), ...createAiRateLimiters(false, (req) => req.path === '/assistant/chat'));

  router.get('/context', requireAuth(), async (req: Request, res: Response) => {
    if (!canViewWholeSite(req)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'Editor access required.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const ctx = await buildSiteContext(getDatabase(dbPath()), getSiteDir());
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.format === 'markdown') {
      res.type('text/markdown; charset=utf-8').send(siteContextMarkdown(ctx));
      return;
    }
    res.json({ success: true, data: ctx, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** GET /api/v1/ai/tools: every tool with its schemas, kind and required permission. */
  router.get('/tools', requireAuth(), (req: Request, res: Response) => {
    sendPagedItems(req, res, listTools().map(describeTool), { defaultLimit: 500 });
  });

  /** POST /api/v1/ai/tools/:name with the tool input as the JSON body. */
  router.post('/tools/:name', requireAuth(), async (req: Request, res: Response) => {
    try {
      const name = String(req.params.name);
      const data = await invokeTool(toolContext(req, 'rest'), name, req.body ?? {});
      const untrusted = getTool(name)?.siteContent ? { untrustedContent: true, notice: UNTRUSTED_NOTICE } : {};
      res.json({ success: true, data, meta: { ...meta(), ...untrusted } });
    } catch (err) {
      sendError(res, err);
    }
  });

  const conn = () => getDatabase(dbPath());
  const note = (req: Request) => (typeof (req.body as { note?: unknown } | undefined)?.note === 'string' ? (req.body as { note: string }).note : '');
  const handle =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response): Promise<void> =>
      fn(req, res).catch((err: unknown) => sendError(res, err));

  /** AI policy (Admin → AI → Policy). */
  router.get('/policy', requirePermission('settings:manage'), handle(async (_req, res) => {
    const c = conn();
    const roleRows = await execAll(c.db.select({ id: roles.id, name: roles.name }).from(roles));
    res.json({ success: true, data: { policy: await getAiPolicy(c), modes: POLICY_MODES, roles: roleRows }, meta: meta() });
  }));
  router.put('/policy', requirePermission('settings:manage'), handle(async (req, res) => {
    res.json({ success: true, data: { policy: await setAiPolicy(conn(), req.body) }, meta: meta() });
  }));

  /** AI Proposals inbox: admins see all, other users only their own. */
  router.get('/proposals', requireAuth(), handle(async (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    if (status !== undefined && !['pending', 'applying', 'applied', 'rejected', 'stale', 'undone'].includes(status)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown proposal status filter.', httpStatus: 400 },
        meta: meta(),
      });
      return;
    }
    const manager = hasPerm(req, 'settings:manage');
    const data = await listProposals(conn(), {
      status,
      authorId: manager ? undefined : req.userSession!.user.id,
      page: Number(req.query.page ?? 1),
      limit: Number(req.query.limit ?? 20),
    });
    res.json({ success: true, data, meta: meta() });
  }));
  router.get('/proposals/:id', requireAuth(), handle(async (req, res) => {
    const p = await getProposal(conn(), String(req.params.id));
    if (!p || (!hasPerm(req, 'settings:manage') && p.authorId !== req.userSession!.user.id)) throw new ToolError('NOT_FOUND', 'Proposal not found.', 404);
    res.json({ success: true, data: p, meta: meta() });
  }));
  /** Approve, undo or reject; each review is written to the AI audit log too. */
  const review = (action: 'approve' | 'undo' | 'reject') =>
    handle(async (req, res) => {
      const c = conn();
      const id = String(req.params.id);
      const user = req.userSession!.user;
      const p =
        action === 'approve'
          ? await approveProposal(c, getSiteDir(), user, id, note(req))
          : action === 'undo'
            ? await undoProposal(c, getSiteDir(), user, id)
            : await rejectProposal(c, user, id, note(req));
      await recordAudit(c, { user, via: 'admin', tool: p.tool, outcome: action === 'approve' ? 'approved' : action === 'undo' ? 'undone' : 'rejected', detail: p.note ?? undefined, proposalId: p.id });
      res.json({ success: true, data: p, meta: meta() });
    });
  router.post('/proposals/:id/approve', requirePermission('settings:manage'), review('approve'));
  router.post('/proposals/:id/undo', requirePermission('settings:manage'), review('undo'));
  router.post('/proposals/:id/reject', requirePermission('settings:manage'), review('reject'));

  /** Built-in assistant settings (bring your own key; the key is never sent back, only its last 4 characters). */
  router.get('/assistant/settings', requirePermission('settings:manage'), handle(async (_req, res) => {
    const c = conn();
    res.json({ success: true, data: { ...(await getAssistantSettings(c)), budget: await getAiBudgetStatus(c) }, meta: meta() });
  }));
  router.put('/assistant/settings', requirePermission('settings:manage'), handle(async (req, res) => {
    res.json({ success: true, data: await setAssistantSettings(conn(), req.body), meta: meta() });
  }));

  /** POST /api/v1/ai/assistant/chat { messages: [{ role, content }] }: one assistant turn, tools run server-side. */
  router.post('/assistant/chat', requireAuth(), handle(async (req, res) => {
    const messages = (req.body as { messages?: unknown } | undefined)?.messages;
    const data = await runAssistant(conn(), getSiteDir(), req.userSession!.user, messages);
    res.json({ success: true, data, meta: meta() });
  }));

  /** AI audit log with filters: ?tool=&user=&outcome=&via=&page=&limit= (unknown outcome/via: 400, not an empty 200) */
  router.get('/audit', requirePermission('settings:manage'), handle(async (req, res) => {
    const q = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? String(req.query[k]) : undefined);
    const outcomes: AuditOutcome[] = ['ok', 'proposal', 'denied', 'error', 'approved', 'rejected', 'undone'];
    const vias: ToolVia[] = ['mcp', 'rest', 'cli', 'admin', 'assistant'];
    const outcome = q('outcome');
    const via = q('via');
    if (outcome && !outcomes.includes(outcome as AuditOutcome)) throw new ToolError('VALIDATION_ERROR', `outcome must be one of: ${outcomes.join(', ')}.`, 400);
    if (via && !vias.includes(via as ToolVia)) throw new ToolError('VALIDATION_ERROR', `via must be one of: ${vias.join(', ')}.`, 400);
    const data = await listAudit(conn(), { tool: q('tool'), user: q('user'), outcome, via, page: Number(q('page') ?? 1), limit: Number(q('limit') ?? 50) });
    res.json({ success: true, data, meta: meta() });
  }));

  return router;
}

/** After a successful write to models, post types, plugins or themes, refresh a generated AGENTS.md. */
export function refreshAgentsAfterChange(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        if (res.statusCode < 400) scheduleAgentsRefresh(() => getDatabase(dbPath()), getSiteDir());
      });
    }
    next();
  };
}
