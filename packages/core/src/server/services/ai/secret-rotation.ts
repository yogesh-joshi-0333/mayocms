/**
 * @module services/ai/secret-rotation.ts
 * @description Re-seals every encrypted secret in the database under the current `MAYO_SECRET_KEY`.
 * Procedure: copy the old key to `MAYO_SECRET_KEY_PREVIOUS`, set a new `MAYO_SECRET_KEY`, run `mayo secrets:rotate`,
 * then remove `MAYO_SECRET_KEY_PREVIOUS`. Safe to repeat. A row that cannot be opened with either key is left alone
 * and reported, never overwritten.
 */
import { eq, like } from 'drizzle-orm';
import { schemaFor, type DatabaseConnection } from '../../db/client.js';
import { execAll, execRun } from '../../db/async-adapter.js';
import { aiTables } from './proposals.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from './secret-box.js';

export interface RotationReport {
  rotated: number;
  unreadable: string[];
}

const LICENCE_PURPOSE = 'licence';
const reseal = (box: string, purpose: string): string => encryptSecret(decryptSecret(box, purpose), purpose);

export async function rotateSecrets(conn: DatabaseConnection): Promise<RotationReport> {
  if (!secretKeyConfigured()) throw new Error('MAYO_SECRET_KEY is not set (or too short); nothing to rotate to.');
  const sql = await aiTables(conn);
  const report: RotationReport = { rotated: 0, unreadable: [] };

  const attempt = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
      report.rotated++;
    } catch {
      report.unreadable.push(label);
    }
  };

  for (const row of await sql.all('SELECT user_id, secret FROM user_totp')) {
    const box = String(row.secret);
    if (!box.startsWith('v1:')) continue; // legacy plain value
    await attempt(`user_totp:${String(row.user_id)}`, async () => {
      await sql.run('UPDATE user_totp SET secret = ? WHERE user_id = ?', [reseal(box, 'totp-secret'), row.user_id]);
    });
  }

  for (const row of await sql.all('SELECT id, sealed_key FROM licences')) {
    if (row.sealed_key == null || row.sealed_key === '') continue; // no key stored: nothing to rotate
    await attempt(`licences:${String(row.id)}`, async () => {
      if (typeof row.sealed_key !== 'string') throw new Error('damaged licence key');
      await sql.run('UPDATE licences SET sealed_key = ? WHERE id = ?', [reseal(row.sealed_key, LICENCE_PURPOSE), row.id]);
    });
  }

  // Plugin secrets (`plugin_secret:<slug>:<name>`, sealed as `enc1:` + box): re-sealed, and a plain one is sealed now.
  const { siteSettings } = schemaFor(conn.db);
  for (const row of await execAll(conn.db.select().from(siteSettings).where(like(siteSettings.key, 'plugin%')))) {
    if (!row.key.startsWith('plugin_secret:')) continue;
    const rest = row.key.slice('plugin_secret:'.length);
    const purpose = `plugin-secret:${rest}`;
    await attempt(row.key, async () => {
      // `<slug>:<name>` with both parts present, or the purpose would not match the one it was sealed under.
      if (!/^[^:]+:.+$/.test(rest) || typeof row.value !== 'string') throw new Error('damaged plugin secret key');
      const plain = row.value.startsWith('enc1:') ? decryptSecret(row.value.slice(5), purpose) : row.value;
      await execRun(conn.db.update(siteSettings).set({ value: `enc1:${encryptSecret(plain, purpose)}` }).where(eq(siteSettings.key, row.key)));
    });
  }

  // Webhook signing secrets (`enc1:` + box, bound to the webhook): re-sealed, and a plain one is sealed now.
  for (const row of await sql.all('SELECT id, secret FROM webhooks')) {
    const id = String(row.id);
    const stored = String(row.secret);
    const purpose = `webhook-secret:${id}`;
    await attempt(`webhooks:${id}`, async () => {
      const plain = stored.startsWith('enc1:') ? decryptSecret(stored.slice(5), purpose) : stored;
      await sql.run('UPDATE webhooks SET secret = ? WHERE id = ?', [`enc1:${encryptSecret(plain, purpose)}`, id]);
    });
  }

  // Per-form webhook secrets (task 130): JSON in site_settings, same sealing.
  for (const row of await execAll(conn.db.select().from(siteSettings).where(like(siteSettings.key, 'form_webhook:%')))) {
    const formId = row.key.slice('form_webhook:'.length);
    await attempt(row.key, async () => {
      const data = JSON.parse(String(row.value)) as { url?: unknown; secret?: unknown };
      if (!formId || typeof data.url !== 'string' || typeof data.secret !== 'string' || !data.secret) {
        throw new Error('damaged form webhook row');
      }
      const purpose = 'form-webhook-secret:' + formId;
      const plain = data.secret.startsWith('enc1:') ? decryptSecret(data.secret.slice(5), purpose) : data.secret;
      const value = JSON.stringify({ url: data.url, secret: 'enc1:' + encryptSecret(plain, purpose) });
      await execRun(conn.db.update(siteSettings).set({ value }).where(eq(siteSettings.key, row.key)));
    });
  }

  for (const row of await sql.all("SELECT name, value FROM mayo_ai_settings WHERE name IN ('assistant', 'server')")) {
    const name = String(row.name);
    // Parsed and validated inside the attempt: a damaged row is reported and left alone, and the
    // rest of the rotation still runs. A row is only written once every secret in it re-sealed.
    await attempt(`mayo_ai_settings:${name}`, async () => {
      const data = JSON.parse(String(row.value)) as unknown;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('damaged settings row');
      const record = data as Record<string, unknown>;
      if (name === 'assistant') {
        if (record.apiKeyBox !== null && record.apiKeyBox !== undefined && record.apiKeyBox !== '') {
          if (typeof record.apiKeyBox !== 'string') throw new Error('damaged assistant key');
          record.apiKeyBox = reseal(record.apiKeyBox, 'ai-provider-key');
        }
      } else {
        const secrets = record.secrets ?? {};
        if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) throw new Error('damaged server secrets');
        const resealed: Record<string, string> = {};
        for (const [key, box] of Object.entries(secrets as Record<string, unknown>)) {
          if (typeof box !== 'string' || !box) throw new Error('damaged server secret');
          resealed[key] = reseal(box, `setting:${key}`);
        }
        record.secrets = resealed;
      }
      await sql.run('UPDATE mayo_ai_settings SET value = ? WHERE name = ?', [JSON.stringify(record), name]);
    });
  }
  return report;
}
