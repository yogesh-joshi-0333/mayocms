/**
 * @module routes/audit.ts
 * @description Read-only viewer, verifier and export for the tamper-evident audit log (/api/v1/audit).
 * There is no write route: entries are only appended by the server itself.
 */
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getSiteDir } from '../config/paths.js';
import { requirePermission } from '../middleware/auth.js';
import { auditActorNames, ensureAuditPermission, listAudit, verifyAuditLog } from '../services/audit/audit-log-service.js';
import { API_VERSION } from '../http/api-version.js';

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
}

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

/** CSV cell with quotes doubled; cells starting with = + - @ are prefixed so spreadsheets do not run them as formulas. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function auditRouter(): Router {
  const router = Router();
  // Sites made before audit:read existed get the permission on the first request.
  router.use((_req, _res, next) => {
    ensureAuditPermission(getDatabase(getDbPath())).then(() => next(), next);
  });

  /** GET /api/v1/audit?afterSeq=&limit= — entries oldest first (limit 1-500, default 100).
   *  With ?order=newest the newest come first and &beforeSeq= gives the next page. `names` has the people by user id. */
  router.get('/', requirePermission('audit:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const afterRaw = Number(req.query.afterSeq);
    const afterSeq = Number.isFinite(afterRaw) && afterRaw >= 0 ? Math.trunc(afterRaw) : undefined;
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(req.query.limit)) || 100));
    const newest = req.query.order === 'newest';
    const beforeRaw = Number(req.query.beforeSeq);
    const beforeSeq = newest && Number.isFinite(beforeRaw) && beforeRaw > 0 ? Math.trunc(beforeRaw) : undefined;
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const date = (v: unknown) => {
      const t = str(v, 40);
      return t && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : undefined;
    };
    const filter = { action: str(req.query.action, 80), actorId: str(req.query.actorId, 80), from: date(req.query.from), to: date(req.query.to) };
    const items = await listAudit(db as never, { ...(newest ? { newest, beforeSeq, limit } : { afterSeq, limit }), ...filter });
    const next = items.length === limit ? items[items.length - 1]!.seq : null;
    const names = await auditActorNames(db, items);
    res.status(200).json({ success: true, data: { items, names, ...(newest ? { nextBeforeSeq: next } : { nextAfterSeq: next }) }, meta: meta() });
  });

  /** GET /api/v1/audit/verify — re-computes the whole hash chain. */
  router.get('/verify', requirePermission('audit:read'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const result = await verifyAuditLog(db as never);
    res.status(200).json({ success: true, data: result, meta: meta() });
  });

  /** GET /api/v1/audit/export?format=csv|ndjson — the full log, streamed page by page. */
  router.get('/export', requirePermission('audit:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const csv = req.query.format !== 'ndjson';
    res.status(200);
    res.setHeader('Content-Type', csv ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log.${csv ? 'csv' : 'ndjson'}"`);
    if (csv) res.write('seq,at,actorId,action,targetType,targetId,details,prevHash,hash\n');
    let after: number | undefined;
    for (;;) {
      const page = await listAudit(db as never, { afterSeq: after, limit: 500 });
      if (page.length === 0) break;
      for (const e of page) {
        res.write(
          csv
            ? [e.seq, e.at, e.actorId, e.action, e.targetType, e.targetId, e.details === undefined ? '' : JSON.stringify(e.details), e.prevHash, e.hash].map(csvCell).join(',') + '\n'
            : JSON.stringify(e) + '\n'
        );
      }
      after = page[page.length - 1]!.seq;
    }
    res.end();
  });

  return router;
}
