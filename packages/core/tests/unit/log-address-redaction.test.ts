import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import pino from 'pino';
import { REDACT_PATHS, redactUrl, requestLogSerializers } from '../../src/server/logger.js';

describe('addresses and headers in the request log', () => {
  it('hides the token of a reset, invite, verify or preview address', () => {
    expect(redactUrl('/admin/reset-password?token=abc123&invite=1')).toBe('/admin/reset-password?token=[Redacted]&invite=1');
    expect(redactUrl('/login?verify=1&token=zzz')).toBe('/login?verify=1&token=[Redacted]');
    expect(redactUrl('/__preview?token=p1.99.hmac')).toBe('/__preview?token=[Redacted]');
    expect(redactUrl('/posts?page=2&q=news')).toBe('/posts?page=2&q=news');
  });
  it('hides the token of a download address', () => {
    expect(redactUrl('/api/v1/downloads/TOKEN.abc?x=1')).toBe('/api/v1/downloads/[Redacted]?x=1');
  });
  it('never writes the setup code header', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[Redacted]' }, serializers: requestLogSerializers }, sink);
    log.info({ req: { method: 'POST', url: '/admin/reset-password?token=SECRET9', headers: { 'x-mayo-setup-token': 'SETUPCODE7' } } }, 'request');
    expect(out).not.toContain('SECRET9');
    expect(out).not.toContain('SETUPCODE7');
  });

  // A real login request carries the password in req.body and the session in the Cookie/Set-Cookie
  // headers (and rawHeaders, a flat array). pino-http hands the raw req/res to the serializer, so the
  // serializer must keep an allowlist only — never the whole request — or the access log stores every
  // password and live session cookie.
  it('never writes a real login password, body, cookie or Set-Cookie', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[Redacted]' }, serializers: requestLogSerializers }, sink);
    const req = {
      id: 'r1', method: 'POST', url: '/api/v1/auth/login', query: {},
      body: { email: 'a@b.test', password: 'PLAINPW_MUST_NOT_LEAK' },
      headers: { cookie: 'mayo_session=COOKIE_MUST_NOT_LEAK', authorization: 'Bearer TOKEN_MUST_NOT_LEAK' },
      rawHeaders: ['Cookie', 'mayo_session=COOKIE_MUST_NOT_LEAK', 'Authorization', 'Bearer TOKEN_MUST_NOT_LEAK'],
    };
    const res = { statusCode: 200, req, getHeader: () => 'mayo_session=COOKIE_MUST_NOT_LEAK', setHeader: () => undefined };
    log.info({ req, res }, 'request completed');
    for (const secret of ['PLAINPW_MUST_NOT_LEAK', 'COOKIE_MUST_NOT_LEAK', 'TOKEN_MUST_NOT_LEAK']) {
      expect(out, `leaked ${secret}`).not.toContain(secret);
    }
    expect(out).not.toContain('rawHeaders');
    expect(out).toContain('"statusCode":200');
    expect(out).toContain('/api/v1/auth/login');
  });
});
