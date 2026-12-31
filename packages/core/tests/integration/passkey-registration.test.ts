import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { createPasskeyChallenge } from '../../src/server/services/auth/passkey-service.js';
import { assertionPayload, createAuthenticator, encodeCbor, registrationPayload, type SoftAuthenticator } from './webauthn-helpers.js';

// B21: registration must verify the authenticator's attestation, never trust a client-supplied key.
describe('passkey registration verification (B21)', () => {
  let server: Server;
  let baseUrl: string;
  let rpId: string;
  let tempBaseDir: string;
  let adminCookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, origins: process.env.PASSKEY_ORIGINS };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-passkey-reg-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    rpId = '127.0.0.1';
    process.env.PASSKEY_ORIGINS = baseUrl;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Passkey Site', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    for (const [key, value] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['PASSKEY_ORIGINS', prev.origins]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function newChallenge(): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/passkeys/register/options`, { method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'Password123!' }) });
    const { data } = (await res.json()) as { data: { challenge: string; authenticatorSelection: Record<string, unknown> } };
    // Sign-in asks for no name first, so the key must be stored on the device (U46).
    expect(data.authenticatorSelection).toMatchObject({ residentKey: 'required', requireResidentKey: true });
    return data.challenge;
  }

  async function register(body: Record<string, unknown>): Promise<{ status: number; code?: string; data?: { credentialId: string } }> {
    const res = await fetch(`${baseUrl}/api/v1/auth/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Key', ...body }),
    });
    const json = (await res.json()) as { data?: { credentialId: string }; error?: { code: string } };
    return { status: res.status, code: json.error?.code, data: json.data };
  }

  async function login(auth: SoftAuthenticator, counter: number): Promise<number> {
    const opt = await fetch(`${baseUrl}/api/v1/auth/passkeys/login/options`, { method: 'POST' });
    const { challenge } = ((await opt.json()) as { data: { challenge: string } }).data;
    const res = await fetch(`${baseUrl}/api/v1/auth/passkeys/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(assertionPayload(auth, { challenge, origin: baseUrl, rpId, counter })),
    });
    return res.status;
  }

  for (const kind of ['es256', 'rs256', 'ed25519'] as const) {
    it(`registers a ${kind} credential from the attestation and can log in with it`, async () => {
      const auth = createAuthenticator(kind);
      const res = await register(registrationPayload(auth, { challenge: await newChallenge(), origin: baseUrl, rpId }));
      expect(res.status).toBe(201);
      expect(res.data?.credentialId).toBe(auth.credentialId.toString('base64url'));
      expect(await login(auth, 1)).toBe(200);
    });
  }

  it('a passkey sign-in keeps the limit of 20 sessions and writes a line in the audit log', async () => {
    const auth = createAuthenticator();
    expect((await register(registrationPayload(auth, { challenge: await newChallenge(), origin: baseUrl, rpId }))).status).toBe(201);
    const [admin] = await rawQuery('SELECT id FROM users WHERE username = ?', ['admin']);
    const future = new Date(Date.now() + 3600_000).toISOString();
    for (let i = 0; i < 25; i++) {
      await rawQuery('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)', [`old-${i}`.padEnd(20, 'x'), admin!.id, future, new Date(Date.now() - (100 - i) * 1000).toISOString()]);
    }
    const before = (await rawQuery("SELECT count(*) AS n FROM audit_log WHERE action = 'auth.login'"))[0]!.n;
    expect(await login(auth, 1)).toBe(200);
    const count = Number((await rawQuery('SELECT count(*) AS n FROM sessions WHERE user_id = ?', [admin!.id]))[0]!.n);
    expect(count).toBeLessThanOrEqual(20);
    const after = (await rawQuery("SELECT count(*) AS n FROM audit_log WHERE action = 'auth.login'"))[0]!.n;
    expect(Number(after)).toBe(Number(before) + 1);
  });

  it('refuses a client-supplied public key and credential id', async () => {
    const auth = createAuthenticator();
    const attacker = createAuthenticator();
    const challenge = await newChallenge();
    // The payload schema is strict: smuggled credential fields are refused outright
    // (400), never trusted and never silently stored. The challenge is not consumed
    // by a payload that never reaches verification, so the clean retry below works
    // and stores only the attested credential.
    const res = await register({
      ...registrationPayload(auth, { challenge, origin: baseUrl, rpId }),
      credentialId: attacker.credentialId.toString('base64url'),
      publicKeySpki: 'AAAA',
    });
    expect(res).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(await login(attacker, 1)).toBe(401);

    const clean = await register(registrationPayload(auth, { challenge, origin: baseUrl, rpId }));
    expect(clean.status).toBe(201);
    expect(clean.data?.credentialId).toBe(auth.credentialId.toString('base64url'));
    expect(await login(attacker, 1)).toBe(401);
  });

  it('rejects the old payload without an attestation', async () => {
    const res = await register({ credentialId: 'abc', publicKeySpki: 'abc', challenge: await newChallenge() });
    expect(res).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });

  const rejections: Array<[string, Partial<Parameters<typeof registrationPayload>[1]>, string]> = [
    ['wrong clientData type', { type: 'webauthn.get' }, 'INVALID_PASSKEY'],
    ['wrong origin', { origin: 'https://evil.example' }, 'INVALID_ORIGIN'],
    ['wrong rpIdHash', { rpId: 'evil.example' }, 'INVALID_RP_ID'],
    ['missing user presence', { flags: 0x44 }, 'USER_NOT_PRESENT'],
    ['missing user verification', { flags: 0x41 }, 'USER_NOT_VERIFIED'],
    ['missing attested credential data', { flags: 0x05 }, 'INVALID_ATTESTATION'],
  ];
  for (const [label, override, code] of rejections) {
    it(`rejects ${label}`, async () => {
      const auth = createAuthenticator();
      const res = await register(registrationPayload(auth, { challenge: await newChallenge(), origin: baseUrl, rpId, ...override }));
      expect(res).toMatchObject({ status: 400, code });
    });
  }

  it('rejects a reused challenge', async () => {
    const challenge = await newChallenge();
    expect((await register(registrationPayload(createAuthenticator(), { challenge, origin: baseUrl, rpId }))).status).toBe(201);
    const again = await register(registrationPayload(createAuthenticator(), { challenge, origin: baseUrl, rpId }));
    expect(again).toMatchObject({ status: 400, code: 'INVALID_CHALLENGE' });
  });

  it('rejects a challenge issued to another user or to an anonymous login', async () => {
    for (const challenge of [await createPasskeyChallenge('some-other-user'), await createPasskeyChallenge()]) {
      const res = await register(registrationPayload(createAuthenticator(), { challenge, origin: baseUrl, rpId }));
      expect(res).toMatchObject({ status: 400, code: 'INVALID_CHALLENGE' });
    }
  });

  it('rejects malformed CBOR attestation objects', async () => {
    const good = registrationPayload(createAuthenticator(), { challenge: 'x', origin: baseUrl, rpId });
    const goodBytes = Buffer.from(good.attestationObject, 'base64url');
    const deep = Buffer.concat([Buffer.alloc(40, 0x81), Buffer.from([0x00])]); // 40 nested arrays
    const bad = [
      goodBytes.subarray(0, goodBytes.length - 5), // truncated
      Buffer.concat([goodBytes, Buffer.from([0x00])]), // trailing byte
      Buffer.from([0xbf, 0xff]), // indefinite-length map
      Buffer.from([0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), // absurd array length
      deep,
      Buffer.concat([Buffer.from([0xa2]), encodeCbor('fmt'), encodeCbor('none'), encodeCbor('fmt'), encodeCbor('none')]), // duplicate key
      encodeCbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', 'not-bytes']])),
    ];
    for (const attestationObject of bad) {
      const res = await register({ clientDataJSON: registrationPayload(createAuthenticator(), { challenge: await newChallenge(), origin: baseUrl, rpId }).clientDataJSON, attestationObject: attestationObject.toString('base64url') });
      expect(res).toMatchObject({ status: 400, code: 'INVALID_ATTESTATION' });
    }
  });
});
