import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import { closeDatabase, createDatabase, getDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { REDACT_PATHS } from '../../src/server/logger.js';
import { decryptSecret, encryptSecret } from '../../src/server/services/ai/secret-box.js';
import { aiTables } from '../../src/server/services/ai/proposals.js';
import { rotateSecrets } from '../../src/server/services/ai/secret-rotation.js';

const OLD = 'old-key-old-key-old-key-old-key-0123456789';
const NEW = 'new-key-new-key-new-key-new-key-9876543210';

describe('secret key rotation', () => {
  let dir: string;
  const saved = { key: process.env.MAYO_SECRET_KEY, prev: process.env.MAYO_SECRET_KEY_PREVIOUS, db: process.env.DATABASE_PATH, url: process.env.DATABASE_URL, client: process.env.DATABASE_CLIENT };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-rotate-'));
    process.env.DATABASE_PATH = join(dir, 'mayo.db');
    delete process.env.DATABASE_URL;
    process.env.DATABASE_CLIENT = 'sqlite';
    closeDatabase();
    const c = createDatabase(process.env.DATABASE_PATH);
    runMigrations(c.db);
    c.close();
    process.env.MAYO_SECRET_KEY = OLD;
    delete process.env.MAYO_SECRET_KEY_PREVIOUS;
  });

  afterEach(() => {
    closeDatabase();
    for (const [k, v] of [['MAYO_SECRET_KEY', saved.key], ['MAYO_SECRET_KEY_PREVIOUS', saved.prev], ['DATABASE_PATH', saved.db], ['DATABASE_URL', saved.url], ['DATABASE_CLIENT', saved.client]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens boxes sealed under the previous key, and only while it is set', () => {
    const box = encryptSecret('hunter2');
    process.env.MAYO_SECRET_KEY = NEW;
    expect(() => decryptSecret(box)).toThrow();
    process.env.MAYO_SECRET_KEY_PREVIOUS = OLD;
    expect(decryptSecret(box)).toBe('hunter2');
  });

  it('re-encrypts every stored secret so the old key is no longer needed', async () => {
    const conn = getDatabase(process.env.DATABASE_PATH);
    const sql = await aiTables(conn);
    const assistant = { provider: 'openai', apiKeyBox: encryptSecret('sk-live-1', 'ai-provider-key') };
    const server = { values: {}, secrets: { SMTP_PASSWORD: encryptSecret('smtp-pw', 'setting:SMTP_PASSWORD') } };
    await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('assistant', ?)", [JSON.stringify(assistant)]);
    await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('server', ?)", [JSON.stringify(server)]);
    await sql.run("INSERT INTO licences (id, origin, site, sealed_key, updated_at) VALUES ('plugin:x', 'https://m', '', ?, 'now')", [encryptSecret('lic-1', 'licence')]);

    process.env.MAYO_SECRET_KEY = NEW;
    process.env.MAYO_SECRET_KEY_PREVIOUS = OLD;
    const report = await rotateSecrets(conn);
    expect(report.unreadable).toEqual([]);
    expect(report.rotated).toBe(3);

    delete process.env.MAYO_SECRET_KEY_PREVIOUS; // the old key is retired
    const [a] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'assistant'");
    expect(decryptSecret(JSON.parse(String(a!.value)).apiKeyBox, 'ai-provider-key')).toBe('sk-live-1');
    const [s] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'server'");
    expect(decryptSecret(JSON.parse(String(s!.value)).secrets.SMTP_PASSWORD, 'setting:SMTP_PASSWORD')).toBe('smtp-pw');
    const [l] = await sql.all("SELECT sealed_key FROM licences WHERE id = 'plugin:x'");
    expect(decryptSecret(String(l!.sealed_key), 'licence')).toBe('lic-1');
  });

  it('reports a row it cannot open and leaves it untouched', async () => {
    const conn = getDatabase(process.env.DATABASE_PATH);
    const sql = await aiTables(conn);
    const box = encryptSecret('lic-1', 'licence');
    await sql.run("INSERT INTO licences (id, origin, site, sealed_key, updated_at) VALUES ('plugin:x', 'https://m', '', ?, 'now')", [box]);
    process.env.MAYO_SECRET_KEY = NEW; // no previous key set
    const report = await rotateSecrets(conn);
    expect(report.unreadable).toEqual(['licences:plugin:x']);
    const [l] = await sql.all("SELECT sealed_key FROM licences WHERE id = 'plugin:x'");
    expect(String(l!.sealed_key)).toBe(box);
  });
});

describe('log redaction', () => {
  it('never writes passwords, tokens or cookies', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[Redacted]' } }, sink);
    // Distinctive sentinels: short values like 't1' can appear by chance in the pino line's own
    // fields (hostname, pid) and fail the assertion on some runners (seen on a macOS CI runner).
    log.info({ password: 'sentinelPasswordOne', user: { password: 'sentinelPasswordTwo', token: 'sentinelTokenThree' }, req: { headers: { authorization: 'Bearer sentinelAuthFour', cookie: 'sid=sentinelCookieFive' } } }, 'login');
    for (const leaked of ['sentinelPasswordOne', 'sentinelPasswordTwo', 'sentinelTokenThree', 'sentinelAuthFour', 'sentinelCookieFive']) expect(out).not.toContain(leaked);
    expect(out).toContain('[Redacted]');
  });
  it('never writes database addresses, mail passwords or storage and encryption keys', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[Redacted]' } }, sink);
    log.info({ databaseUrl: 'postgres://u:sentinelDbPwSix@h/db', config: { smtpPass: 'sentinelSmtpSeven', secretAccessKey: 'sentinelAccessEight', MAYO_SECRET_KEY: 'sentinelMayoNine', totpSecret: 'sentinelTotpTen' } }, 'config');
    for (const leaked of ['sentinelDbPwSix', 'sentinelSmtpSeven', 'sentinelAccessEight', 'sentinelMayoNine', 'sentinelTotpTen']) expect(out).not.toContain(leaked);
  });
});
