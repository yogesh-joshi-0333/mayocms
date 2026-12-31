/**
 * @module middleware/audit-actions.ts
 * @description Writes sensitive admin actions to the audit log from one table, so that a route cannot forget it.
 * Actions with facts of their own (sign-ins, role changes, settings, plugin installs) are recorded by their routes.
 * Names of fields only: a value in a request can be a password or a key.
 */
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getSiteDir } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { recordAudit } from '../services/audit/audit-log-service.js';

type Body = Record<string, unknown>;
type Rule = [method: string, path: RegExp, action: string, target: string, skip?: (req: Request, body: Body) => boolean];

const ONE = '([^/]+)';
const at = (path: string) => new RegExp(`^${path.replaceAll(':id', ONE)}/?$`);
const crud = (path: string, name: string, change: 'PUT' | 'PATCH' = 'PUT'): Rule[] => [
  ['POST', at(path), `${name}.created`, name],
  [change, at(`${path}/:id`), `${name}.updated`, name],
  ['DELETE', at(`${path}/:id`), `${name}.deleted`, name],
];
const onlyTried = (req: Request, body: Body) => body.dryRun === true || req.query.dryRun === 'true';
/** Backup prune previews by default: only an explicit dryRun:false deletes, so only that is audited. */
const prunePreview = (_req: Request, body: Body) => body.dryRun !== false;

export const AUDIT_RULES: Rule[] = [
  ['POST', at('/users'), 'user.created', 'user'],
  ['POST', at('/users/invite'), 'user.invited', 'user'],
  ['POST', at('/users/:id/resend-invite'), 'user.invite_resent', 'user'],
  ['PUT', at('/users/mfa-policy'), 'auth.mfa_policy_updated', 'site'],
  // The role has an entry of its own.
  ['PATCH', at('/users/:id'), 'user.updated', 'user', (_req, body) => Object.keys(body).every((k) => k === 'roleId')],
  ['PATCH', at('/auth/profile'), 'account.updated', 'account'],
  ['POST', at('/auth/email'), 'account.email_change', 'account'],
  ['POST', at('/auth/app-passwords'), 'app_password.created', 'app_password'],
  ['DELETE', at('/auth/app-passwords/:id'), 'app_password.revoked', 'app_password'],
  ['POST', at('/auth/app-passwords/:id/rotate'), 'app_password.rotated', 'app_password'],
  ['POST', at('/auth/api-tokens'), 'api_token.created', 'api_token'],
  ['POST', at('/auth/api-tokens/:id/rotate'), 'api_token.rotated', 'api_token'],
  ['DELETE', at('/auth/api-tokens/:id'), 'api_token.revoked', 'api_token'],
  ['POST', at('/wp/v2/users/me/application-passwords'), 'app_password.created', 'app_password'],
  ['DELETE', at('/wp/v2/users/me/application-passwords/:id'), 'app_password.revoked', 'app_password'],
  ['POST', at('/auth/passkeys/register/verify'), 'passkey.created', 'passkey'],
  ['DELETE', at('/auth/passkeys/:id'), 'passkey.deleted', 'passkey'],
  ['POST', at('/auth/totp/recovery-codes'), 'account.recovery_codes', 'account'],
  ['DELETE', at('/auth/sessions'), 'account.signed_out_others', 'account'],
  ['DELETE', at('/auth/sessions/:id'), 'account.signed_out_others', 'account'],
  ['PUT', at('/settings/server/:id'), 'server_settings.updated', 'server_settings'],
  ['PUT', at('/settings/locales'), 'settings.languages', 'settings'],
  ['PUT', at('/ai/policy'), 'ai.policy_updated', 'ai'],
  ['PUT', at('/ai/assistant/settings'), 'ai.assistant_updated', 'ai'],
  ...crud('/schema/models', 'model'),
  ...crud('/schema/post-types', 'content_type', 'PATCH'),
  ['PUT', at('/schema/post-types/:id/field-order'), 'content_type.updated', 'content_type'],
  ['POST', at('/schema/post-types/:id/fields'), 'field.created', 'content_type'],
  ['PATCH', at('/schema/fields/:id'), 'field.updated', 'field'],
  ['DELETE', at('/schema/fields/:id'), 'field.deleted', 'field'],
  ['POST', at('/redirects/import'), 'redirect.imported', 'redirect'],
  ...crud('/routes', 'route'),
  ...crud('/webhooks', 'webhook'),
  ['POST', at('/webhooks/:id/rotate-secret'), 'webhook.secret_rotated', 'webhook'],
  ['POST', at('/webhooks/:id/deliveries/:id/redeliver'), 'webhook.redelivered', 'webhook'],
  ['POST', at('/webhooks/:id/test'), 'webhook.test_queued', 'webhook'],
  ['POST', at('/tools/jobs/:id/retry'), 'job.retried', 'job'],
  ['POST', at('/tools/jobs/:id/cancel'), 'job.cancelled', 'job'],
  ['DELETE', at('/tools/jobs/:id'), 'job.deleted', 'job'],
  ['POST', at('/tools/jobs/purge-completed'), 'job.purged_completed', 'job'],
  ['POST', at('/tools/jobs/purge-dead'), 'job.purged_dead', 'job'],
  ['DELETE', at('/plugins/:id'), 'plugin.deleted', 'plugin'],
  ['POST', at('/plugins/:id/rollback'), 'plugin.rolled_back', 'plugin'],
  ['PUT', at('/plugins/:id/settings'), 'plugin.settings_updated', 'plugin'],
  ['POST', at('/marketplace/install'), 'marketplace.installed', 'package'],
  ['DELETE', at('/marketplace/licences/[^/]+/:id'), 'licence.removed', 'licence'],
  ['POST', at('/themes/upload'), 'theme.installed', 'theme'],
  ['DELETE', at('/themes/:id'), 'theme.deleted', 'theme'],
  ['POST', at('/themes/:id/activate'), 'theme.activated', 'theme'],
  ['POST', at('/themes/:id/rollback'), 'theme.rolled_back', 'theme'],
  ['POST', at('/themes/:id/sample-content'), 'theme.sample_content_added', 'theme'],
  ['DELETE', at('/themes/:id/sample-content'), 'theme.sample_content_removed', 'theme'],
  ['PUT', at('/themes/:id/files/content'), 'theme.file_changed', 'theme'],
  ['POST', at('/themes/:id/files/restore'), 'theme.file_restored', 'theme'],
  ['POST', at('/customizer/publish'), 'theme.customized', 'theme'],
  ['GET', at('/tools/export'), 'content.exported', 'content'],
  ['POST', at('/tools/import'), 'content.imported', 'content', (_req, body) => body.preview === 'true'],
  ['POST', at('/tools/backups'), 'backup.created', 'backup'],
  ['GET', at('/tools/backups/:id/download'), 'backup.downloaded', 'backup'],
  ['DELETE', at('/tools/backups/:id'), 'backup.deleted', 'backup'],
  ['POST', at('/tools/backups/:id/restore'), 'backup.restored', 'backup', onlyTried],
  ['POST', at('/tools/backups/prune'), 'backup.pruned', 'backup', prunePreview],
  ['POST', at('/tools/cache/purge'), 'cache.purged', 'cache'],
  ['POST', at('/tools/jobs/recurring/:id/run'), 'jobs.recurring_run', 'job'],
  ['PUT', at('/tools/maintenance'), 'maintenance.changed', 'site'],
  ['PUT', at('/tools/maintenance/schedule'), 'maintenance.scheduled', 'site'],
  ['DELETE', at('/tools/maintenance/schedule'), 'maintenance.schedule_cleared', 'site'],
  ['POST', at('/tools/jobs/pause'), 'jobs.pause_changed', 'site'],
  ['POST', at('/tools/audit-retention/run'), 'audit.retention_run', 'audit'],
  ['GET', at('/tools/diagnostics/bundle'), 'diagnostics.downloaded', 'site'],
  ['POST', at('/tools/jobs/history-retention/run'), 'jobs.history_pruned', 'job'],
  ['POST', at('/tools/jobs/paused-types'), 'jobs.type_paused', 'job'],
  ['DELETE', at('/tools/jobs/paused-types/:id'), 'jobs.type_resumed', 'job'],
  ['POST', at('/tools/updates/install'), 'update.started', 'site'],
  ['POST', at('/tools/updates/rollback'), 'update.rolled_back', 'site'],
  ['POST', at('/payments/orders/:id/refund'), 'payment.refunded', 'order'],
  ['POST', at('/payments/orders/:id/cancel-subscription'), 'payment.subscription_cancelled', 'order'],
  ['POST', at('/payments/unmatched/:id/dismiss'), 'payment.unmatched_dismissed', 'order'],
  ['GET', at('/audit/export'), 'audit.exported', 'audit'],
];

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : undefined);

export function auditActions(req: Request, res: Response, next: NextFunction): void {
  const matched = AUDIT_RULES.flatMap((rule) => {
    const m = rule[0] === req.method ? rule[1].exec(req.path) : null;
    return m ? [{ rule, id: m[1] }] : [];
  })[0];
  if (!matched) return next();

  let written: Promise<void> | undefined;
  const write = (): Promise<void> => {
    if (written) return written;
    const [, , action, targetType, skip] = matched.rule;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Body;
    if (!req.userSession || res.statusCode >= 400 || skip?.(req, body)) return (written = Promise.resolve());
    const fields = Object.keys(body).filter((k) => /^[\w.-]{1,40}$/.test(k)).slice(0, 30).sort();
    let id: string | undefined;
    try {
      id = text(decodeURIComponent(matched.id ?? ''));
    } catch {
      id = text(matched.id);
    }
    // The database is looked up now: after a restore it is a new one.
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    return (written = recordAudit(db, {
      actorId: req.userSession.user.id,
      action,
      targetType,
      targetId: id ?? text(body.slug) ?? text(body.username) ?? text(body.email) ?? text(body.name) ?? text(body.path) ?? text(req.file?.originalname) ?? null,
      ...(fields.length > 0 ? { details: { fields } } : {}),
    }));
  };

  // The entry is written before the answer goes out. Downloads and empty answers do not pass here: they are caught at the end.
  const send = res.send.bind(res);
  res.send = (payload) => {
    res.send = send;
    void write().finally(() => send(payload));
    return res;
  };
  res.on('finish', () => void write());
  next();
}
