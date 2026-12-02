import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '../../src/server/config/env.js';
import { defineConfig, loadSiteConfig } from '../../src/server/config/site-config.js';
import { formatStartupError } from '../../src/server/startup-errors.js';

const KEYS = ['PORT', 'HOST', 'SITE_URL', 'DATABASE_CLIENT', 'DATABASE_URL', 'DATABASE_PATH', 'UPLOADS_DIR', 'LOG_LEVEL'];

describe('F7: mayo.config in the site folder', () => {
  let siteDir: string;
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-config-'));
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    for (const k of KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('defineConfig returns the config unchanged (typing helper)', () => {
    expect(defineConfig({ port: 5000 })).toEqual({ port: 5000 });
  });

  it('loads mayo.config.ts as defaults; .env and environment variables win', async () => {
    writeFileSync(
      join(siteDir, 'mayo.config.ts'),
      `interface Cfg { port: number; siteUrl: string; database: { path: string }; uploadsDir: string }
const config: Cfg = { port: 5123, siteUrl: 'https://from-config.test', database: { path: './db/site.db' }, uploadsDir: 'files' };
export default config;\n`
    );
    writeFileSync(join(siteDir, '.env'), 'SITE_URL=https://from-dotenv.test\n');
    process.env.PORT = '6000';

    expect(await loadSiteConfig(siteDir)).toBe(join(siteDir, 'mayo.config.ts'));
    expect(process.env.PORT).toBe('6000');
    expect(process.env.SITE_URL).toBe('https://from-dotenv.test');
    expect(process.env.DATABASE_PATH).toBe(join(siteDir, 'db', 'site.db'));
    expect(process.env.UPLOADS_DIR).toBe(join(siteDir, 'files'));
  });

  it('accepts mayo.config.mjs and returns null without a config file', async () => {
    expect(await loadSiteConfig(siteDir)).toBeNull();
    writeFileSync(join(siteDir, 'mayo.config.mjs'), `export default { database: { client: 'postgres', url: 'postgres://u:p@localhost/db' } };\n`);
    await loadSiteConfig(siteDir);
    expect(process.env.DATABASE_CLIENT).toBe('postgres');
    expect(process.env.DATABASE_URL).toBe('postgres://u:p@localhost/db');
  });

  it('rejects unknown or invalid options with a clear startup message', async () => {
    const file = join(siteDir, 'mayo.config.mjs');
    writeFileSync(file, `export default { port: 'eighty', themee: 'x' };\n`);
    const err = await loadSiteConfig(siteDir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    const message = formatStartupError(err, { siteDir });
    expect(message).toContain(`${file} is invalid`);
    expect(message).toMatch(/port: /);
    expect(message).toMatch(/themee/);
    expect(process.env.PORT).toBeUndefined();
  });

  it('reports a config file that cannot be loaded', async () => {
    writeFileSync(join(siteDir, 'mayo.config.js'), 'export default {\n');
    const err = await loadSiteConfig(siteDir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).issues[0]).toMatch(/could not load the file/);
  });
});
