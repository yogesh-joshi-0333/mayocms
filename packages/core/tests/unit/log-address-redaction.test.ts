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
});
