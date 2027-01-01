import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// SEC-SSRF (#110): every server file that makes an outbound request must be listed here with the reason
// its target is safe. A new caller fails this test until someone has looked at it. Callers whose target
// can be set by a user, a plugin or a remote document must use the shared private-address check.

const SRC = join(__dirname, '..', '..', 'src', 'server');

/** Files whose target comes from user, plugin or remote input: they must use the shared check. */
const GUARDED = [
  'services/plugins/plugin-http.ts',
  'services/ai/ai-http.ts',
  'services/webhooks/webhook-service.ts',
  'services/marketplace/marketplace-service.ts',
];

/** Files with a fixed, owner-configured or own-server target (reason in the value). */
const FIXED_TARGET: Record<string, string> = {
  'plugin-api.ts': 'type declaration only',
  'testing.ts': 'test helper talking to its own test server',
  'server.ts': 'health call to the own listen address',
  'services/ai/assistant.ts': 'uses guardedAiFetch from ai-http',
  'services/media/storage-provider.ts': 'S3 / storage endpoint set by the owner in server settings',
  'services/payments/stripe.ts': 'fixed Stripe API host',
  'services/system/server-settings.ts': 'reads the site\'s own public media URL',
  'services/system/system-info.ts': 'fixed registry URL, redirects refused',
  'services/system/updater/health.ts': 'health call to the own listen address',
  'services/system/updater/manifest.ts': 'update source set by the owner, HTTPS only',
  'services/system/telemetry.ts': 'fixed telemetry endpoint, opt-in',
  'services/starters/starter-files.ts': 'text of a starter theme: the call runs in the visitor\'s browser, to the own site',
  'services/db/backup-service.ts': 'passes the storage client through',
  'services/email/mailer.ts': 'SMTP host set by the owner',
  'routes/embed.ts': 'fixed YouTube/Vimeo/Spotify oEmbed hosts, validated id only, redirects refused, signed-in editors only',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const CALL = /(^|[^.\w])(fetch|fetchFn|fetchImpl)\(|\b(https?|http)\.(request|get)\(|\bnet\.connect\(/;

function callers(): string[] {
  const found: string[] = [];
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    const hit = text.split('\n').some((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && CALL.test(l));
    if (hit) found.push(relative(SRC, file).split(sep).join('/'));
  }
  return found.sort();
}

describe('outbound request callers', () => {
  const found = callers();

  it('every file that makes an outbound request is known', () => {
    const known = new Set([...GUARDED, ...Object.keys(FIXED_TARGET)]);
    const unknown = found.filter((f) => !known.has(f));
    expect(unknown, `new outbound caller: add it to GUARDED or FIXED_TARGET after checking its target`).toEqual([]);
  });

  for (const f of GUARDED) {
    it(`${f} uses the shared private-address check`, () => {
      const text = readFileSync(join(SRC, f), 'utf8');
      expect(text).toMatch(/isPrivateOrReservedIp/);
    });
  }
});
